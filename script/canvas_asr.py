"""Offline canvas ASR worker. One JSON request on stdin; NDJSON on stdout.

Only already installed dependencies and local model directories are used. This
worker deliberately does not install packages, download models, or accept model
identifiers from a model hub.
"""

import contextlib
import ctypes
import errno
import json
import math
import os
from pathlib import Path
import re
import socket
import sys
import time


MAX_REQUEST_BYTES = 1024 * 1024
MAX_SEGMENTS = 100000
MAX_TEXT_CHARACTERS = 8 * 1024 * 1024


class WorkerError(Exception):
    """A configuration or model error suitable for the parent process."""


def local_path(value, label, directory=False):
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        raise WorkerError("%s路径无效" % label)
    candidate = Path(value).expanduser()
    if not (candidate.is_dir() if directory else candidate.is_file()):
        raise WorkerError("%s必须是已存在的本地%s" % (label, "目录" if directory else "文件"))
    return str(candidate.resolve())


def integer_option(config, key):
    value = config.get(key, 0)
    if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= 20:
        raise WorkerError("%s必须是 0 至 20 的整数" % key)
    return value


def validate_config(config):
    if not isinstance(config, dict):
        raise WorkerError("ASR 配置必须是 JSON 对象")
    normalized = {
        "wordTimes": config.get("wordTimes") is True,
        "audioPath": local_path(config.get("audioPath"), "音频"),
        "modelPath": local_path(config.get("modelPath"), "Whisper 模型", True),
        "device": config.get("device", "auto"),
        "computeType": config.get("computeType", "default"),
        "diarization": config.get("diarization", "no"),
        "speakerCount": integer_option(config, "speakerCount"),
        "minSpeakers": integer_option(config, "minSpeakers"),
        "maxSpeakers": integer_option(config, "maxSpeakers"),
    }
    if normalized["device"] not in ("auto", "cpu", "cuda"):
        raise WorkerError("本地设备必须为 auto、cpu 或 cuda")
    if normalized["computeType"] not in ("default", "int8", "int8_float16", "float16", "float32"):
        raise WorkerError("本地计算精度无效")
    if normalized["diarization"] not in ("yes", "no"):
        raise WorkerError("说话人区分参数必须为 yes 或 no")
    for key, limit in (("language", 40), ("hotwords", 4000)):
        value = config.get(key, "")
        if not isinstance(value, str) or len(value) > limit:
            raise WorkerError("%s参数无效或过长" % key)
        normalized[key] = value.strip()
    minimum, maximum = normalized["minSpeakers"], normalized["maxSpeakers"]
    count = normalized["speakerCount"]
    if minimum and maximum and minimum > maximum:
        raise WorkerError("最少说话人数不能大于最多说话人数")
    if count and (minimum > count or maximum and count > maximum):
        raise WorkerError("指定说话人数必须在人数范围内")
    if normalized["diarization"] == "yes":
        normalized["pyannoteModelPath"] = local_path(config.get("pyannoteModelPath"), "Pyannote 模型", True)
        normalized["pyannoteConfigPath"] = local_path(str(Path(normalized["pyannoteModelPath"]) / "config.yaml"), "Pyannote config.yaml 配置")
    return normalized


def finite_time(value):
    if isinstance(value, bool):
        raise WorkerError("模型返回了无效时间戳")
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        raise WorkerError("模型返回了无效时间戳") from None
    if not math.isfinite(number) or number < 0:
        raise WorkerError("模型返回了无效时间戳")
    return number


def speaker_turns(output):
    """Read both pyannote 4.x DiarizeOutput and legacy Annotation output."""
    annotation = getattr(output, "speaker_diarization", output)
    if annotation is None or not callable(getattr(annotation, "itertracks", None)):
        raise WorkerError("说话人模型未返回有效的区间数据")
    turns = []
    for interval, _track, speaker in annotation.itertracks(yield_label=True):
        start, end = finite_time(interval.start), finite_time(interval.end)
        if end < start:
            raise WorkerError("说话人模型返回了倒置的时间区间")
        label = " ".join(str(speaker).split())[:160]
        if label and end > start:
            turns.append({"start": start, "end": end, "speaker": label})
        if len(turns) > MAX_SEGMENTS:
            raise WorkerError("说话人区间过多，请拆分音频")
    if not turns:
        raise WorkerError("说话人模型没有识别到有效的说话区间")
    return sorted(turns, key=lambda turn: (turn["start"], turn["end"], turn["speaker"]))


def assign_speakers(segments, turns):
    """Assign the greatest aggregate overlapping speaker; ties are stable.

    Repeated overlapping turns of the same speaker count as their union. A
    transcript in a silence gap has no speaker instead of borrowing a label
    from a distant turn.
    """
    ordered_turns = sorted(turns, key=lambda turn: (turn["start"], turn["end"], turn["speaker"]))
    cursor, active = 0, []
    results = [dict(segment) for segment in segments]
    for position in sorted(range(len(results)), key=lambda index: (results[index]["start"], results[index]["end"])):
        segment = results[position]
        while cursor < len(ordered_turns) and ordered_turns[cursor]["start"] < segment["end"]:
            active.append(ordered_turns[cursor])
            cursor += 1
        active = [turn for turn in active if turn["end"] > segment["start"]]
        intervals = {}
        for turn in active:
            start = max(segment["start"], turn["start"])
            end = min(segment["end"], turn["end"])
            if end > start:
                intervals.setdefault(turn["speaker"], []).append((start, end))
        best_speaker, best_duration = None, 0.0
        for speaker, overlaps in intervals.items():
            duration, left, right = 0.0, None, None
            for start, end in sorted(overlaps):
                if left is None:
                    left, right = start, end
                elif start <= right:
                    right = max(right, end)
                else:
                    duration += right - left
                    left, right = start, end
            if left is not None:
                duration += right - left
            if duration > best_duration:
                best_speaker, best_duration = speaker, duration
        if best_speaker is not None:
            segment["speaker"] = best_speaker
    return results


def configure_offline_environment():
    for key in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE", "HF_HUB_DISABLE_TELEMETRY", "DO_NOT_TRACK"):
        os.environ[key] = "1"
    os.environ["PYANNOTE_METRICS_ENABLED"] = "0"


@contextlib.contextmanager
def offline_network():
    """Prevent a model config or dependency from silently downloading files."""
    original_connect = socket.socket.connect
    original_connect_ex = socket.socket.connect_ex
    original_getaddrinfo = socket.getaddrinfo

    def connect(connection, address):
        if connection.family in (socket.AF_INET, socket.AF_INET6):
            raise OSError(errno.EPERM, "本地 ASR 禁止网络访问，请补齐离线模型文件")
        return original_connect(connection, address)

    def connect_ex(connection, address):
        if connection.family in (socket.AF_INET, socket.AF_INET6):
            return errno.EPERM
        return original_connect_ex(connection, address)

    def getaddrinfo(*_args, **_kwargs):
        raise OSError(errno.EPERM, "本地 ASR 禁止网络访问，请补齐离线模型文件")

    socket.socket.connect, socket.socket.connect_ex = connect, connect_ex
    socket.getaddrinfo = getaddrinfo
    try:
        yield
    finally:
        socket.socket.connect, socket.socket.connect_ex = original_connect, original_connect_ex
        socket.getaddrinfo = original_getaddrinfo


def cuda_runtime_available():
    """Check Windows CUDA libraries before CT2 can abort the native process."""
    if sys.platform != "win32":
        return True
    try:
        for library in ("cublas64_12.dll", "cublasLt64_12.dll", "cudnn64_9.dll", "cudnn_ops64_9.dll", "cudnn_cnn64_9.dll"):
            ctypes.WinDLL(library)
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0
    except (OSError, ImportError, RuntimeError):
        return False


def gpu_info():
    if sys.platform != "win32":
        return {}
    try:
        driver = ctypes.WinDLL("nvcuda.dll")
        device, memory = ctypes.c_int(), ctypes.c_size_t()
        name = ctypes.create_string_buffer(256)
        if driver.cuInit(0) or driver.cuDeviceGet(ctypes.byref(device), 0):
            return {}
        if driver.cuDeviceGetName(name, len(name), device) or driver.cuDeviceTotalMem_v2(ctypes.byref(memory), device):
            return {}
        return {"name": name.value.decode(errors="replace"), "memory": memory.value // (1024*1024)}
    except (OSError, AttributeError):
        return {}


def recommended(memory, supported):
    # Leave room for the desktop and decoder when loading Large-v2.
    if memory and memory < 3072:
        return "cpu", "int8"
    if memory >= 6000 and "float16" in supported:
        return "cuda", "float16"
    if "int8_float16" in supported:
        return "cuda", "int8_float16"
    if "int8" in supported:
        return "cuda", "int8"
    return "cpu", "int8"


def local_runtime(config, emit):
    device, compute_type = config["device"], config["computeType"]
    if device != "cpu" and not cuda_runtime_available():
        if device == "cuda":
            raise WorkerError("GPU 不可用，请检查 NVIDIA 显卡和驱动、CUDA 12 / cuDNN 9 运行库，或选择自动设备与默认精度")
        device = "cpu"
        # Explicit GPU-only precision must not be silently changed.
        emit({"type": "progress", "stage": "loading", "detail": "当前使用 CPU 离线识别"})
    elif device == "auto" and compute_type == "default" and sys.platform == "win32":
        try:
            import ctranslate2
            device, compute_type = recommended(gpu_info().get("memory", 0), ctranslate2.get_supported_compute_types("cuda"))
        except (ImportError, RuntimeError, AttributeError):
            device, compute_type = "cpu", "int8"
    if device == "cpu":
        if compute_type in ("float16", "int8_float16"):
            raise WorkerError("CPU 不支持 float16 精度，请选择 int8、float32 或默认精度")
        if compute_type == "default":
            compute_type = "int8"
    return device, compute_type


def transcribe(config, emit):
    emit({"type": "progress", "stage": "loading", "detail": "正在加载本地 Whisper 模型"})
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        raise WorkerError("缺少或无法加载 faster-whisper，请在所配置的 Python 环境中安装 faster-whisper 及其运行依赖") from None
    device, compute_type = local_runtime(config, emit)
    emit({"type":"progress", "stage":"loading", "device":device,
          "detail":f"本地识别 · {device.upper()} · {compute_type}"})
    model = WhisperModel(config["modelPath"], device=device, compute_type=compute_type, local_files_only=True)
    options = {"initial_prompt": config["hotwords"] or None}
    if config.get("wordTimes"):
        options["word_timestamps"] = True
    if config["language"]:
        options["language"] = config["language"]
    generated, info = model.transcribe(config["audioPath"], **options)
    duration = getattr(info, "duration", 0) or 0
    duration = float(duration) if isinstance(duration, (int, float)) and math.isfinite(duration) and duration > 0 else 0
    segments, characters = [], 0
    last_report, last_percent = 0.0, -1
    emit({"type": "progress", "stage": "transcribing", "percent": 0, "detail": "正在识别本地音频"})
    for generated_segment in generated:
        text = str(getattr(generated_segment, "text", "")).strip()
        if not text:
            continue
        start, end = finite_time(generated_segment.start), finite_time(generated_segment.end)
        if end < start:
            raise WorkerError("Whisper 返回了倒置的字幕时间区间")
        characters += len(text)
        if len(segments) >= MAX_SEGMENTS or characters > MAX_TEXT_CHARACTERS:
            raise WorkerError("识别结果过大，请将音频拆分后重试")
        segments.append({"index": len(segments) + 1, "start": round(start, 3), "end": round(end, 3), "text": text})
        if config.get("wordTimes"):
            segments[-1]["words"] = [{"text": w.word, "start": round(w.start, 3), "end": round(w.end, 3)}
                                     for w in (generated_segment.words or []) if w.end > w.start]
        percent = min(94, max(0, int(end / duration * 94))) if duration else None
        now = time.monotonic()
        if now - last_report >= 1 or percent is not None and percent > last_percent:
            progress = {"type": "progress", "stage": "transcribing", "detail": "已识别 %d 段" % len(segments)}
            if percent is not None:
                progress["percent"] = percent
                last_percent = percent
            emit(progress)
            last_report = now
    if not segments:
        raise WorkerError("本地识别没有返回有效的文字内容")
    return segments


def diarize(config, segments, emit):
    emit({"type": "progress", "stage": "diarizing", "percent": 95, "detail": "正在区分说话人"})
    try:
        from pyannote.audio import Pipeline
    except ImportError:
        raise WorkerError("缺少或无法加载 pyannote.audio，请在所配置的 Python 环境中安装 pyannote.audio 及其运行依赖") from None
    # pyannote 4.x accepts directories; legacy versions require config.yaml.
    # Passing the verified local file works in both and cannot become a hub ID.
    pipeline = Pipeline.from_pretrained(config["pyannoteConfigPath"])
    if pipeline is None:
        raise WorkerError("无法从本地目录加载 Pyannote 模型，请检查离线模型文件")
    if config["device"] in ("cpu", "cuda"):
        try:
            import torch
        except ImportError:
            raise WorkerError("说话人区分缺少 PyTorch 运行依赖") from None
        pipeline.to(torch.device(config["device"]))
    options = {}
    if config["speakerCount"]:
        options["num_speakers"] = config["speakerCount"]
    else:
        if config["minSpeakers"]:
            options["min_speakers"] = config["minSpeakers"]
        if config["maxSpeakers"]:
            options["max_speakers"] = config["maxSpeakers"]
    return assign_speakers(segments, speaker_turns(pipeline(config["audioPath"], **options)))


def process_request(config, emit):
    normalized = validate_config(config)
    configure_offline_environment()
    with offline_network(), contextlib.redirect_stdout(sys.stderr):
        segments = transcribe(normalized, emit)
        if normalized["diarization"] == "yes":
            segments = diarize(normalized, segments, emit)
    if os.name == "nt" and config.get("simplified") is True:
        def simplified(text):
            size = max(4, len(text) * 3 + 2)
            buf = ctypes.create_unicode_buffer(size)
            if ctypes.windll.kernel32.LCMapStringW(0x0804, 0x02000000, text, -1, buf, size):
                return buf.value.replace("麽", "么")
            return text
        for segment in segments:
            segment["text"] = simplified(segment["text"])
            for word in segment.get("words", []):
                word["text"] = simplified(word["text"])
    emit({"type": "progress", "stage": "complete", "percent": 100, "detail": "本地语音识别完成"})
    return segments


def safe_error(error, config):
    message = " ".join(str(error).split()) or error.__class__.__name__
    if isinstance(config, dict):
        for key in ("audioPath", "modelPath", "pyannoteModelPath", "hotwords"):
            value = config.get(key)
            if isinstance(value, str) and len(value) >= 4:
                message = message.replace(value, "[%s]" % key)
                if key != "hotwords":
                    try:
                        message = message.replace(str(Path(value).resolve()), "[%s]" % key)
                    except (OSError, ValueError):
                        pass
    message = re.sub(r"(?i)(authorization\s*[=:]\s*)(?:bearer\s+)?[^\s,;]+", r"\1[redacted]", message)
    message = re.sub(r"(?i)(token|api[_ -]?key|authorization|password|secret)\s*[=:]\s*\S+", r"\1=[redacted]", message)
    return message[:1000]


def diagnose(model_path, test):
    configure_offline_environment()
    result = {"python":sys.version.split()[0], "gpu":gpu_info(), "asr":False, "cuda":False}
    with offline_network():
        try:
            from faster_whisper import WhisperModel
            import ctranslate2
            result["asr"] = True
            result["cuda"] = cuda_runtime_available()
            device, precision = local_runtime({"device":"auto","computeType":"default"}, lambda _: None)
            result["mode"] = f"{device.upper()} · {precision}"
            if test:
                import numpy as np
                model = WhisperModel(model_path, device=device, compute_type=precision, local_files_only=True)
                segments, _ = model.transcribe(np.zeros(16000, dtype=np.float32), language="zh", beam_size=1)
                list(segments)
                result["tested"] = True
        except Exception:
            result["tested"] = False
    return result


def main():
    # Preserve a private protocol descriptor and redirect dependency/native stdout
    # to stderr. Even model loaders that print directly from C cannot corrupt NDJSON.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace", newline="\n")
    protocol = os.fdopen(os.dup(sys.stdout.fileno()), "w", encoding="utf-8", errors="replace", buffering=1, newline="\n")
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr

    def emit(event):
        protocol.write(json.dumps(event, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
        protocol.flush()

    config = None
    try:
        if len(sys.argv) == 3 and sys.argv[1] in ("--diagnose", "--test-model"):
            emit(diagnose(sys.argv[2], sys.argv[1]=="--test-model"))
            return 0
        request = sys.stdin.buffer.read(MAX_REQUEST_BYTES + 1)
        if len(request) > MAX_REQUEST_BYTES:
            raise WorkerError("ASR 配置请求过大")
        config = json.loads(request.decode("utf-8-sig"))
        segments = process_request(config, emit)
        emit({"type": "result", "segments": segments})
        return 0
    except (json.JSONDecodeError, UnicodeError):
        emit({"type": "error", "message": "ASR 配置不是有效的 UTF-8 JSON"})
        return 1
    except Exception as error:
        prefix = "" if isinstance(error, WorkerError) else "本地识别失败："
        emit({"type": "error", "message": prefix + safe_error(error, config)})
        return 1
    finally:
        protocol.close()


if __name__ == "__main__":
    sys.exit(main())

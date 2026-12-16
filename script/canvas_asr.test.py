"""Run with: python script/canvas_asr.test.py (no ASR dependencies required)."""

import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch


WORKER_PATH = Path(__file__).with_name("canvas_asr.py")
SPEC = importlib.util.spec_from_file_location("canvas_asr", str(WORKER_PATH))
worker = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(worker)


def segment(start, end, text):
    return types.SimpleNamespace(start=start, end=end, text=text)


class Annotation:
    def __init__(self, turns):
        self.turns = turns

    def itertracks(self, yield_label=False):
        assert yield_label
        for start, end, speaker in self.turns:
            yield types.SimpleNamespace(start=start, end=end), "track", speaker


class AsrWorkerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="liveflow-asr-worker-")
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name).resolve()
        self.audio = root / "audio.wav"
        self.audio.write_bytes(b"mock audio, never decoded")
        self.whisper = root / "whisper"
        self.whisper.mkdir()
        self.pyannote = root / "pyannote-model"
        self.pyannote.mkdir()
        (self.pyannote / "config.yaml").write_text("# fake local model config, never loaded\n", encoding="utf-8")
        self.config = {"audioPath": str(self.audio), "modelPath": str(self.whisper)}
        self.environment = patch.dict(os.environ, {}, clear=False)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def fake_modules(self, segments=None, turns=None, output_style="new"):
        calls = {}
        generated = segments if segments is not None else [segment(0, 1, " 第一段 "), segment(1, 1.2, " "), segment(1.2, 3, "第二段")]

        class WhisperModel:
            def __init__(self, model_path, **options):
                calls["whisper_load"] = (model_path, options)
                print("dependency loading notice")

            def transcribe(self, audio_path, **options):
                calls["transcribe"] = (audio_path, options)
                return iter(generated), types.SimpleNamespace(duration=3)

        class PipelineInstance:
            def to(self, device):
                calls["device"] = device
                return self

            def __call__(self, audio_path, **options):
                calls["diarize"] = (audio_path, options)
                annotation = Annotation(turns if turns is not None else [(0, 1.1, "SPEAKER_00"), (1.1, 3, "SPEAKER_01")])
                return types.SimpleNamespace(speaker_diarization=annotation) if output_style == "new" else annotation

        class Pipeline:
            @staticmethod
            def from_pretrained(model_path):
                calls["pyannote_load"] = model_path
                return PipelineInstance()

        faster_whisper = types.ModuleType("faster_whisper")
        faster_whisper.WhisperModel = WhisperModel
        pyannote = types.ModuleType("pyannote")
        pyannote_audio = types.ModuleType("pyannote.audio")
        pyannote_audio.Pipeline = Pipeline
        torch = types.ModuleType("torch")
        torch.device = lambda name: "device:%s" % name
        return {"faster_whisper": faster_whisper, "pyannote": pyannote, "pyannote.audio": pyannote_audio, "torch": torch}, calls

    def run_request(self, config, modules):
        events, noise = [], io.StringIO()
        with patch.dict(sys.modules, modules), patch.object(worker, "cuda_runtime_available", return_value=True), contextlib.redirect_stderr(noise):
            result = worker.process_request(config, events.append)
        return result, events, noise.getvalue()

    def test_auto_device_falls_back_before_missing_cuda_can_abort_process(self):
        events = []
        with patch.object(worker, "cuda_runtime_available", return_value=False):
            self.assertEqual(worker.local_runtime({"device": "auto", "computeType": "default"}, events.append), ("cpu", "int8"))
            self.assertIn("CPU", events[0]["detail"])
            with self.assertRaisesRegex(worker.WorkerError, "cuDNN"):
                worker.local_runtime({"device": "cuda", "computeType": "float16"}, events.append)
            with self.assertRaisesRegex(worker.WorkerError, "CPU"):
                worker.local_runtime({"device": "auto", "computeType": "int8_float16"}, events.append)

    def test_precision_for_large_v2(self):
        modes = {"float16", "int8", "int8_float16"}
        self.assertEqual(worker.recommended(2048, modes), ("cpu", "int8"))
        self.assertEqual(worker.recommended(4096, modes), ("cuda", "int8_float16"))
        self.assertEqual(worker.recommended(8192, modes), ("cuda", "float16"))
        self.assertEqual(worker.recommended(8192, set()), ("cpu", "int8"))

    def test_gpu_precision_is_preserved_when_runtime_is_available(self):
        with patch.object(worker, "cuda_runtime_available", return_value=True):
            config = worker.validate_config(dict(self.config, device="cuda", computeType="int8_float16"))
            self.assertEqual(worker.local_runtime(config, lambda event: None), ("cuda", "int8_float16"))

    def test_transcription_uses_local_models_and_prompt_without_diarization(self):
        modules, calls = self.fake_modules()
        config = dict(self.config, device="cpu", computeType="int8", language="zh", hotwords="术语 示例")
        results, events, noise = self.run_request(config, modules)
        self.assertEqual(calls["whisper_load"], (str(self.whisper), {"device": "cpu", "compute_type": "int8", "local_files_only": True}))
        self.assertEqual(calls["transcribe"], (str(self.audio), {"initial_prompt": "术语 示例", "language": "zh"}))
        self.assertEqual(results, [{"index": 1, "start": 0.0, "end": 1.0, "text": "第一段"}, {"index": 2, "start": 1.2, "end": 3.0, "text": "第二段"}])
        self.assertNotIn("pyannote_load", calls)
        self.assertIn("dependency loading notice", noise)
        self.assertEqual(events[-1]["percent"], 100)
        self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
        self.assertEqual(os.environ["PYANNOTE_METRICS_ENABLED"], "0")

    def test_diarization_supports_new_and_legacy_outputs_and_speaker_options(self):
        for output_style in ("new", "legacy"):
            with self.subTest(output_style=output_style):
                modules, calls = self.fake_modules(output_style=output_style)
                config = dict(self.config, pyannoteModelPath=str(self.pyannote), diarization="yes", minSpeakers=1, maxSpeakers=3)
                results, events, _ = self.run_request(config, modules)
                self.assertEqual([item["speaker"] for item in results], ["SPEAKER_00", "SPEAKER_01"])
                self.assertEqual(calls["pyannote_load"], str(self.pyannote / "config.yaml"))
                self.assertEqual(calls["diarize"][1], {"min_speakers": 1, "max_speakers": 3})
                self.assertNotIn("device", calls, "auto must not force GPU")
                self.assertTrue(any(event["stage"] == "diarizing" for event in events))
        modules, calls = self.fake_modules()
        self.run_request(dict(self.config, pyannoteModelPath=str(self.pyannote), diarization="yes", device="cuda", speakerCount=2), modules)
        self.assertEqual(calls["diarize"][1], {"num_speakers": 2})
        self.assertEqual(calls["device"], "device:cuda")

    def test_mapping_sums_union_overlap_and_preserves_silence_and_stable_ties(self):
        segments = [{"index": 1, "start": 0, "end": 5, "text": "合并区间"}, {"index": 2, "start": 5, "end": 7, "text": "相等"}, {"index": 3, "start": 10, "end": 11, "text": "没有重叠"}]
        turns = [{"start": 0, "end": 1.5, "speaker": "A"}, {"start": 0, "end": 1.5, "speaker": "A"}, {"start": 1.5, "end": 3.5, "speaker": "B"}, {"start": 5, "end": 6, "speaker": "A"}, {"start": 6, "end": 7, "speaker": "B"}]
        result = worker.assign_speakers(segments, turns)
        self.assertEqual(result[0]["speaker"], "B", "duplicated turns count as union")
        self.assertEqual(result[1]["speaker"], "A")
        self.assertNotIn("speaker", result[2])
        self.assertNotIn("speaker", segments[0], "input segments remain reusable")
        union_result = worker.assign_speakers(segments[:1], turns[:3] + [{"start": 4, "end": 5, "speaker": "A"}])
        self.assertEqual(union_result[0]["speaker"], "A", "separate turns of one speaker are accumulated")

    def test_invalid_paths_numbers_and_empty_results_fail_clearly(self):
        for change in ({"modelPath": "Systran/model-id"}, {"speakerCount": True}, {"minSpeakers": 3, "maxSpeakers": 2}, {"diarization": "yes"}, {"device": "remote"}):
            with self.subTest(change=change), self.assertRaises(worker.WorkerError):
                worker.validate_config(dict(self.config, **change))
        modules, _ = self.fake_modules(segments=[segment(0, 1, " ")])
        with self.assertRaisesRegex(worker.WorkerError, "没有返回有效"):
            self.run_request(self.config, modules)
        modules, _ = self.fake_modules(segments=[segment(float("nan"), 1, "坏时间")])
        with self.assertRaisesRegex(worker.WorkerError, "无效时间戳"):
            self.run_request(self.config, modules)
        (self.pyannote / "config.yaml").unlink()
        with self.assertRaisesRegex(worker.WorkerError, "config.yaml"):
            worker.validate_config(dict(self.config, diarization="yes", pyannoteModelPath=str(self.pyannote)))

    def test_offline_guard_blocks_network_and_restores_socket(self):
        original = socket.socket.connect
        with worker.offline_network():
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
                with self.assertRaisesRegex(OSError, "禁止网络访问"):
                    connection.connect(("127.0.0.1", 9))
                self.assertNotEqual(connection.connect_ex(("127.0.0.1", 9)), 0)
        self.assertIs(socket.socket.connect, original)

    def subprocess_request(self, request, module_source):
        root = Path(self.directory.name)
        (root / "faster_whisper.py").write_text(module_source, encoding="utf-8")
        environment = dict(os.environ, PYTHONPATH=str(root))
        return subprocess.run([sys.executable, "-u", str(WORKER_PATH)], input=request, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", env=environment, timeout=10)

    def test_subprocess_stdout_is_only_ndjson_even_with_native_dependency_noise(self):
        source = """import os
class WhisperModel:
    def __init__(self, *args, **kwargs):
        print('python dependency output')
        os.write(1, b'native dependency output\\n')
    def transcribe(self, *args, **kwargs):
        class Info:
            duration = 1
        class Segment:
            start, end, text = 0, 1, 'mock result'
        return iter([Segment()]), Info()
"""
        completed = self.subprocess_request(json.dumps(self.config), source)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        events = [json.loads(line) for line in completed.stdout.splitlines()]
        self.assertEqual(events[-1]["type"], "result")
        self.assertEqual(events[-1]["segments"][0]["text"], "mock result")
        self.assertIn("python dependency output", completed.stderr)
        self.assertIn("native dependency output", completed.stderr)
        self.assertNotIn("dependency output", completed.stdout)

    def test_subprocess_errors_never_emit_a_result_and_redact_paths(self):
        completed = self.subprocess_request(json.dumps(self.config), "raise ImportError('mock missing module')\n")
        self.assertNotEqual(completed.returncode, 0)
        events = [json.loads(line) for line in completed.stdout.splitlines()]
        self.assertEqual(events[-1]["type"], "error")
        self.assertIn("faster-whisper", events[-1]["message"])
        self.assertFalse(any(event["type"] == "result" for event in events))
        malformed = self.subprocess_request("not JSON", "")
        self.assertNotEqual(malformed.returncode, 0)
        self.assertEqual(json.loads(malformed.stdout)["type"], "error")
        message = worker.safe_error(RuntimeError("bad %s secret=do-not-reveal" % self.audio), self.config)
        self.assertNotIn(str(self.audio), message)
        self.assertNotIn("do-not-reveal", message)


if __name__ == "__main__":
    unittest.main()

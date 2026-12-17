import LanPanel from './LanPanel';
import {Network} from 'lucide-react';
import {uuid} from './uuid';
import React, {useEffect, useRef, useState} from 'react';
import {Check, Cloud, Cpu, LoaderCircle, LockKeyhole, LogOut, Plus, Save, Settings, SlidersHorizontal, Trash2, Wrench, X} from 'lucide-react';
import {request, downloadProject} from './api';
import ToolInstallerPanel from './ToolInstallerPanel';
import ConfigPackage,{ServiceSummary} from './ConfigPackage';
import Environment from './Environment';
import LocalPaths from './LocalPaths';
import './settings.css';
import {SourceCheck,ModelCheck} from './ModelCheck';

const SECRET_FIELDS = new Set(['TENCENT_SECRET_ID', 'TENCENT_SECRET_KEY', 'ALIYUN_ASR_API_KEY']);
const SETTINGS_DEFAULTS = {
  ALIYUN_ASR_BASE_URL: 'https://dashscope.aliyuncs.com/api/v1/',
  ALIYUN_ASR_MODEL: 'paraformer-v2',
  PYTHON_PATH: 'python',
};
const MODEL_CAPABILITIES = [
  ['text', '文本'],
  ['image', '图片生成'],
  ['vision', '图片理解'],
  ['audio_input', '音频理解'],
  ['video_input', '视频理解'],
];
const TASKS = [
  {key: 'summary', label: '分段总结', capability: 'text'},
  {key: 'timeline', label: '时间轴', capability: 'text'},
  {key: 'clips', label: '短视频打点', capability: 'text'},
  {key: 'article', label: '公众号文章 1', capability: 'text'},
  {key: 'article2', label: '公众号文章 2', capability: 'text'},
  {key: 'imageArticle', label: '生图文章', capability: 'text'},
  {key: 'htmlArticle', label: 'HTML 长图', capability: 'text'},
  {key: 'cover', label: '配图生成', capability: 'image'},
];
const TABS = [
  {key: 'tencent', label: '腾讯云', Icon: Cloud},
  {key: 'asr', label: '语音识别', Icon: Cloud},
  {key: 'models', label: '大模型', Icon: Cpu},
  {key: 'defaults', label: '处理默认值', Icon: SlidersHorizontal},
  {key: 'tools', label: '本地工具', Icon: Wrench},
  {key: 'lan', label: '局域网访问', Icon: Network},
  {key: 'security', label: '访问密码', Icon: LockKeyhole},
];
const PROTOCOLS = [
  {value: 'openai-compatible', label: 'OpenAI 兼容'},
  {value: 'anthropic', label: 'Anthropic'},
  {value: 'gemini', label: 'Gemini'},
];
const ASR_ENGINES = [
  {value: '16k_zh', label: '中文普通话 · 通用引擎'},
  {value: '16k_en', label: '英语 · 通用引擎'},
  {value: '16k_zh_en', label: '中英混合 · 大模型 1.0'},
  {value: '16k_zh_en_2.0', label: '中英混合 · 大模型 2.0'},
];
const DEFAULT_FIELDS = [
  {key: 'AI_TEMPERATURE', label: '生成温度', min: 0, max: 2, step: 0.1},
  {key: 'AI_TOP_P', label: 'Top-P', min: 0, max: 1, step: 0.05},
  {key: 'AI_MAX_TOKENS', label: '最大输出 Token', min: 256, max: 1000000, step: 1},
  {key: 'HTML_MAX_TOKENS', label: '长图网页最大输出 Token', min: 256, max: 1000000, step: 1},
  {key: 'AI_SUMMARY_CONCURRENCY', label: '分段处理并发数', min: 1, max: 20, step: 1},
  {key: 'SRT_SEGMENT_MINUTES', label: '字幕每段时长（分钟）', min: 1, max: 240, step: 1},
  {key: 'SRT_OVERLAP_MINUTES', label: '字幕前后重叠（分钟）', min: 0, max: 30, step: 1},
];
const emptyDraft = () => ({settings: {}, modelSources: [], taskBindings: {}});
const serialize = value => JSON.stringify(value);
const clone = value => JSON.parse(JSON.stringify(value));
const modelPair = (sourceId, modelId) => JSON.stringify([sourceId, modelId]);

function cleanBindings(bindings, sources, tasks) {
  return Object.fromEntries(Object.entries(bindings).map(([key, binding]) => {
    if (!binding) return [key, null];
    const task = tasks.find(item => item.key === key);
    const source = sources.find(item => item.id === binding.sourceId);
    const model = source?.models?.find(item => item.id === binding.modelId);
    return [key, model && (!task || model.capabilities?.includes(task.capability))
      ? {...binding, reasoningMode: model.supportsReasoning ? binding.reasoningMode || 'normal' : 'normal'} : null];
  }));
}

export default function SettingsPanel({onClose, onSaved}) {
  const [distribution,setDistribution]=useState({});
  const [tab, setTab] = useState('tencent');
  const [draft, setDraft] = useState(emptyDraft);
  const [tasks, setTasks] = useState(TASKS);
  const [savedSecrets, setSavedSecrets] = useState({});
  const [savedSourceKeys, setSavedSourceKeys] = useState({});
  const [auth, setAuth] = useState(null);
  const [password, setPassword] = useState('');
  const [passwordDraft, setPasswordDraft] = useState({currentPassword: '', newPassword: '', confirmPassword: ''});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [edition, setEdition] = useState('local');
  const [deployingKeys, setDeployingKeys] = useState([]);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const configFileRef = useRef(null);
  const deployingKeysRef = useRef([]);
  const panelRef = useRef(null);
  const draftRef = useRef(draft);
  const baselineRef = useRef(serialize(draft));
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const distributionRef=useRef(null);
  distributionRef.current=distribution;
  const closeRef = useRef(onClose);
  const aliveRef = useRef(true);
  closeRef.current = onClose;
  const dirty = serialize(draft) !== baselineRef.current;
  const needsLogin = Boolean(auth?.enabled && !auth.authenticated);
  const canConfigure = auth && !needsLogin && loaded;

  const acceptSnapshot = data => {
    setEdition(data.runtime?.edition || 'local');
    const settings = {...SETTINGS_DEFAULTS, ...(data.settings || {})};
    const secrets = {};
    for (const key of SECRET_FIELDS) {
      secrets[key] = Boolean(settings[key]);
      settings[key] = '';
    }
    const sourceKeys = {};
    const sources = (data.modelSources || []).map(source => {
      sourceKeys[source.id] = Boolean(source.apiKey);
      return {...clone(source), apiKey: '', models: clone(source.models || [])};
    });
    const next = {settings, modelSources: sources, taskBindings: clone(data.taskBindings || {})};
    draftRef.current = next;
    baselineRef.current = serialize(next);
    dirtyRef.current = false;
    setDraft(next);
    setSavedSecrets(secrets);
    setSavedSourceKeys(sourceKeys);
    setTasks(data.tasks?.length ? data.tasks : TASKS);
    setLoaded(true);
  };

  const loadSettings = async () => {
    const data = await request('/settings');
    if (aliveRef.current) acceptSnapshot(data);
  };
  const initialize = async () => {
    setLoading(true); setError('');
    try {
      const status = await request('/settings/auth/status');
      const info=await request('/settings/distribution').catch(reason=>{if(reason.status===404) return {};throw reason;});
      if (aliveRef.current) setDistribution(info);
      if (!aliveRef.current) return;
      setAuth(status);
      if (!status.enabled || status.authenticated) await loadSettings();
    } catch (failure) {if (aliveRef.current) setError(failure.message);}
    finally {if (aliveRef.current) setLoading(false);}
  };
  const requestClose = () => {
    if (savingRef.current) return;
    if (dirtyRef.current && !window.confirm('设置尚未保存，放弃修改并关闭？')) return;
    if (distributionRef.current?.managed) {
      savingRef.current=true;setSaving(true);
      request('/settings/auth/logout',{method:'POST',body:'{}'}).then(()=>closeRef.current?.())
        .catch(()=>{savingRef.current=false;setSaving(false);setError('未能退出管理员会话，请重试或退出软件');});
      return;
    }
    closeRef.current?.();
  };

  useEffect(() => {
    aliveRef.current = true;
    initialize();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panelRef.current?.focus();
    const onKeyDown = event => {
      if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); requestClose();}
      if (event.key === 'Tab' && panelRef.current) {
        const controls = [...panelRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')]
          .filter(element => element.getClientRects().length);
        if (!controls.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {event.preventDefault(); last.focus();}
        else if (!event.shiftKey && document.activeElement === last) {event.preventDefault(); first.focus();}
      }
    };
    const beforeUnload = event => {if (dirtyRef.current) {event.preventDefault(); event.returnValue = '';}};
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      aliveRef.current = false;
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, []);

  const edit = updater => {
    const next = updater(draftRef.current);
    draftRef.current = next;
    dirtyRef.current = serialize(next) !== baselineRef.current;
    setDraft(next); setError(''); setSuccess('');
  };
  const scalar = (key, value) => edit(current => ({...current, settings: {...current.settings, [key]: value}}));
  const deploymentActiveChange = keys => {
    deployingKeysRef.current = keys;
    setDeployingKeys(current => serialize(current) === serialize(keys) ? current : keys);
  };
  const beforeToolInstall = tool => {
    const baseline = JSON.parse(baselineRef.current);
    if (draftRef.current.settings[tool.settingKey] !== baseline.settings[tool.settingKey]
      && !window.confirm(`“${tool.name}”的路径尚未保存。部署成功会替换当前工具路径，是否继续？`)) return false;
    return true;
  };
  const toolInstalled = ({settingKey, path}) => {
    const baseline = JSON.parse(baselineRef.current);
    baseline.settings = {...baseline.settings, [settingKey]: path};
    const next = {...draftRef.current, settings: {...draftRef.current.settings, [settingKey]: path}};
    baselineRef.current = serialize(baseline);
    draftRef.current = next;
    dirtyRef.current = serialize(next) !== baselineRef.current;
    setDraft(next);
    setSuccess(dirtyRef.current ? '工具部署完成，路径已保存；其他修改仍需点击保存设置。' : '工具部署完成，路径已保存。');
  };
  const updateSource = (id, update) => edit(current => {
    const modelSources = current.modelSources.map(source => {
      if(source.id!==id)return source;
      const next={...source,...update};
      if(['baseUrl','protocol','apiKey'].some(k=>k in update))next.models=source.models.map(m=>({...m,lastTest:null,listed:undefined}));
      return next;
    });
    return {...current, modelSources, taskBindings: cleanBindings(current.taskBindings, modelSources, tasks)};
  });
  const removeSource = id => edit(current => {
    const modelSources = current.modelSources.filter(source => source.id !== id);
    return {...current, modelSources, taskBindings: cleanBindings(current.taskBindings, modelSources, tasks)};
  });
  const updateModel = (sourceId, index, update) => edit(current => {
    const oldSource = current.modelSources.find(source => source.id === sourceId);
    const oldModel = oldSource.models[index];
    const modelSources = current.modelSources.map(source => source.id === sourceId ? {...source, models: source.models.map((model, position) => position === index ? {...model, ...update} : model)} : source);
    if(update.id!==undefined&&update.id!==oldModel.id)Object.assign(modelSources.find(s=>s.id===sourceId).models[index],{lastTest:null,listed:undefined});
    let taskBindings = current.taskBindings;
    if (update.id !== undefined && oldModel.id !== update.id) taskBindings = Object.fromEntries(Object.entries(taskBindings).map(([key, binding]) => [key, binding?.sourceId === sourceId && binding.modelId === oldModel.id ? {...binding, modelId: update.id} : binding]));
    return {...current, modelSources, taskBindings: cleanBindings(taskBindings, modelSources, tasks)};
  });
  const bindTask = (task, value) => edit(current => {
    let binding = null;
    if (value) {const [sourceId, modelId] = JSON.parse(value); binding = {sourceId, modelId, reasoningMode: 'normal'};}
    return {...current, taskBindings: {...current.taskBindings, [task.key]: binding}};
  });
  const login = async event => {
    event.preventDefault();
    if (loggingIn || !password) return;
    setLoggingIn(true); setError('');
    try {
      await request('/settings/auth/login', {method: 'POST', body: JSON.stringify({password})});
      if (!aliveRef.current) return;
      setPassword(''); setSuccess(''); setAuth({enabled: true, authenticated: true});
      if (!loaded || !dirtyRef.current) await loadSettings();
    } catch (failure) {if (aliveRef.current) setError(failure.message);}
    finally {if (aliveRef.current) setLoggingIn(false);}
  };
  const logout = async () => {
    if (dirtyRef.current && !window.confirm('设置尚未保存，放弃修改并退出登录？')) return;
    setLoading(true); setError('');
    try {
      await request('/settings/auth/logout', {method: 'POST', body: '{}'});
      if (!aliveRef.current) return;
      setPasswordDraft({currentPassword: '', newPassword: '', confirmPassword: ''});
      draftRef.current = emptyDraft(); baselineRef.current = serialize(draftRef.current); dirtyRef.current = false;
      setDraft(draftRef.current); setLoaded(false); setAuth({enabled: true, authenticated: false});
    } catch (failure) {if (aliveRef.current) setError(failure.message);}
    finally {if (aliveRef.current) setLoading(false);}
  };
  const changePassword = async () => {
    if (savingRef.current) return;
    setError(''); setSuccess('');
    if (dirtyRef.current) {setError('请先保存其他设置，再修改密码。'); return;}
    if (deployingKeysRef.current.length) {setError('请等待工具部署完成后再修改密码。'); return;}
    if (passwordDraft.newPassword.length < 8 || passwordDraft.newPassword.length > 128 || !passwordDraft.newPassword.trim()) {setError('新密码需为 8 至 128 个字符，且不能全为空白'); return;}
    if (passwordDraft.newPassword !== passwordDraft.confirmPassword) {setError('两次输入的新密码不一致'); return;}
    savingRef.current = true; setSaving(true);
    try {
      const status = await request('/settings/auth/password', {method: 'POST', body: JSON.stringify(passwordDraft)});
      if (!aliveRef.current) return;
      setPasswordDraft({currentPassword: '', newPassword: '', confirmPassword: ''});
      setPassword(''); setAuth(status); setLoaded(false);
      draftRef.current = emptyDraft(); baselineRef.current = serialize(draftRef.current); dirtyRef.current = false;
      setDraft(draftRef.current);
      setSuccess('密码已修改，请使用新密码重新登录。');
    } catch (failure) {
      if (!aliveRef.current) return;
      if (failure.status === 401) setAuth({enabled: true, authenticated: false});
      setError(failure.message);
    } finally {savingRef.current = false; if (aliveRef.current) setSaving(false);}
  };
  const save = async event => {
    event.preventDefault();
    if (tab === 'package' || tab === 'lan') return;
    if (tab === 'security') {await changePassword(); return;}
    if (savingRef.current || !dirtyRef.current) return;
    if (deployingKeysRef.current.length) {setError('请等待工具部署完成后再保存设置；其他修改会继续保留。'); return;}
    const current = draftRef.current;
    const previous = JSON.parse(baselineRef.current);
    const settings = Object.fromEntries(Object.entries(current.settings).filter(([key, value]) => value !== previous.settings[key] && (!SECRET_FIELDS.has(key) || value.trim())));
    for (const source of current.modelSources) {
      if (!source.name.trim()) {setTab('models'); setError('请填写模型源名称。'); return;}
      const modelIds = source.models.map(model => model.id.trim());
      if (modelIds.some(id => !id) || new Set(modelIds).size !== modelIds.length) {setTab('models'); setError(`“${source.name}”的模型 ID 不能为空或重复。`); return;}
    }
    const modelSources = current.modelSources.map(source => ({...source, apiKey: source.apiKey.trim() || (savedSourceKeys[source.id] ? '__SET__' : ''), models: source.models.map(model => ({...model, id: model.id.trim(), label: model.label?.trim() || model.id.trim()}))}));
    savingRef.current = true; setSaving(true); setError(''); setSuccess('');
    try {
      const data = await request('/settings', {method: 'PUT', body: JSON.stringify({settings, modelSources, taskBindings: current.taskBindings})});
      if (!aliveRef.current) return;
      acceptSnapshot(data); setSuccess('设置已保存，后续运行使用新配置。');
      try {await onSaved?.(data);} catch {if (aliveRef.current) setSuccess('设置已保存；重新打开节点属性可加载最新模型选项。');}
    } catch (failure) {
      if (!aliveRef.current) return;
      if (failure.status === 401) setAuth({enabled: true, authenticated: false});
      setError(failure.message);
    } finally {savingRef.current = false; if (aliveRef.current) setSaving(false);}
  };
  const transferPackage=async action=>{
    if (savingRef.current || dirtyRef.current) return;
    savingRef.current=true;setSaving(true);setError('');setSuccess('');
    try {
      const result=await action();
      if (result==='installed') {
        draftRef.current=emptyDraft();baselineRef.current=serialize(draftRef.current);setDraft(draftRef.current);
        setLoaded(false);setTab('tencent');setPassword('');setIncludeSecrets(false);
        await initialize();await onSaved?.();
        setSuccess('配置已生效，管理员设置已锁定。');
      } else if(result==='exported') setSuccess('已生成加密配置包，请将文件与口令分开保管。');
    } finally {savingRef.current=false;setSaving(false);}
  };
  const transferConfig = async file => {
    if (savingRef.current || deployingKeysRef.current.length) return;
    if (file && !window.confirm('导入后将立即应用文件中的设置、模型源与任务绑定。未包含的密钥将保留，当前未保存的修改将被替换。继续？')) return;
    if (!file && dirtyRef.current) {setError('请先保存设置，再导出配置文件。'); return;}
    savingRef.current = true; setSaving(true); setError(''); setSuccess('');
    try {
      if (file) {
        if (file.size > 2 * 1024 * 1024) throw new Error('配置文件不能超过 2 MB');
        const payload = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
        const data = await request('/settings/import', {method: 'POST', body: JSON.stringify(payload)});
        acceptSnapshot(data);
        setSuccess('配置已导入并保存。未包含的密钥按同名模型源 ID 保留，请检查新模型源的凭据。');
        await onSaved?.(data);
      } else {
        const data = await request('/settings/export', {method: 'POST', body: JSON.stringify({includeSecrets})});
        downloadProject(data, `LiveFlow-settings-${new Date().toISOString().slice(0, 10)}.json`);
        setSuccess(includeSecrets ? '配置已导出，文件包含明文密钥，请妥善保管。' : '配置已导出，不包含密钥。');
      }
    } catch (failure) {
      if (failure.status === 401) setAuth({enabled: true, authenticated: false});
      setError(failure instanceof SyntaxError ? '配置文件不是有效的 JSON' : failure.message);
    } finally {savingRef.current = false; if (aliveRef.current) setSaving(false);}
  };
  const localFields = new Set(['PYTHON_PATH', 'WHISPER_MODEL_PATH', 'PYANNOTE_MODEL_PATH', 'ASR_LOCAL_DEVICE', 'ASR_LOCAL_COMPUTE_TYPE']);
  const field = (key, label, options = {}) => edition === 'cloud' && localFields.has(key) ? null : <label className="settings-field" key={key}>
    <span>{label}{SECRET_FIELDS.has(key) && savedSecrets[key] && <small>已保存</small>}</span>
    {options.options ? <select aria-label={label} disabled={saving || deployingKeys.includes(key)} value={draft.settings[key] ?? ''} onChange={event => scalar(key, event.target.value)}>{!options.options.some(option => option.value === draft.settings[key]) && <option value={draft.settings[key] ?? ''}>{draft.settings[key] || '使用默认设置'}</option>}{options.options.filter(option => !(edition === 'cloud' && key === 'ASR_PROVIDER' && option.value === 'local')).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
      : <input aria-label={label} type={SECRET_FIELDS.has(key) ? 'password' : options.type || 'text'} autoComplete={SECRET_FIELDS.has(key) ? 'new-password' : 'off'} value={draft.settings[key] ?? ''} placeholder={SECRET_FIELDS.has(key) && savedSecrets[key] ? '已保存，留空保留' : options.placeholder || ''} disabled={saving || deployingKeys.includes(key)} min={options.min} max={options.max} step={options.step} onChange={event => scalar(key, event.target.value)} />}
    {options.help && <p>{options.help}</p>}
  </label>;

  return <div className="settings-overlay" onMouseDown={event => {if (event.target === event.currentTarget) requestClose();}}>
    <section className="settings-panel" role="dialog" aria-modal="true" aria-label="系统设置" tabIndex={-1} ref={panelRef}>
      <header className="settings-header"><span className="settings-header-icon"><Settings size={20}/></span><div><h1>系统设置</h1><p>连接云服务，统一管理节点使用的模型与默认参数。</p></div><button className="settings-close" type="button" aria-label="关闭系统设置" onClick={requestClose} disabled={saving}><X size={20}/></button></header>
      {!canConfigure && success && <div className="settings-success settings-message" role="status">{success}</div>}
      {loading ? <div className="settings-loading"><LoaderCircle size={23} className="status-spinner"/><span>正在加载配置…</span></div> : !canConfigure ? <div className="settings-login"><LockKeyhole size={29}/>{distribution.managed && <ServiceSummary status={distribution.managed}/>}{distribution.desktop && needsLogin && <><Environment/><LocalPaths/></>}<h2>{needsLogin ? distribution.managed?'管理员登录':'解锁系统设置' : '暂时无法读取设置'}</h2>{needsLogin ? <form onSubmit={login}><label className="settings-field"><span>设置密码</span><input autoFocus type="password" autoComplete="current-password" value={password} disabled={loggingIn} onChange={event => {setPassword(event.target.value); setError('');}} /></label>{error && <p className="settings-error" role="alert">{error}</p>}<button className="button primary" disabled={loggingIn || !password} type="submit">{loggingIn ? <LoaderCircle size={14} className="status-spinner"/> : <LockKeyhole size={14}/>}登录</button></form> : <><p className="settings-error" role="alert">{error || '请稍后重试。'}</p><button className="button" onClick={initialize}>重新加载</button></>}</div> : <form className="settings-form" onSubmit={save}>
        <div className="settings-body"><nav className="settings-nav" aria-label="设置分类">{(distribution.local ? [...TABS,{key:'package',label:'加密配置',Icon:LockKeyhole}] : TABS.filter(item=>edition!=='cloud'||!['tools','lan'].includes(item.key))).map(({key, label, Icon}) => <button key={key} type="button" className={tab === key ? 'active' : ''} aria-current={tab === key ? 'page' : undefined} onClick={() => setTab(key)}><Icon size={16}/>{label}</button>)}<p>配置保存在当前服务端，后续运行自动使用。</p>{auth?.enabled && <button className="settings-logout" type="button" onClick={logout} disabled={saving}><LogOut size={14}/>退出设置登录</button>}</nav>
          <div className="settings-content">
            {tab==='lan' && <LanPanel/>}
            {tab==='package' && <ConfigPackage distribution={distribution} draft={draft} disabled={saving || dirty || deployingKeys.length>0} onTransfer={transferPackage}/>}
            {!distribution.managed && tab!=='lan' && tab!=='package' && <section className="settings-transfer"  aria-label="配置文件导入导出">
              <strong>配置文件</strong><p>导入后立即应用云服务、模型源、任务绑定与默认参数。导出前请先保存设置。</p>
              <div className="settings-transfer-actions">
                <input ref={configFileRef} type="file" accept=".json,application/json" hidden aria-label="选择配置文件" onChange={event => {const file = event.target.files?.[0]; event.target.value = ''; if (file) transferConfig(file);}}/>
                <button className="button" type="button" disabled={saving || deployingKeys.length > 0} onClick={() => configFileRef.current.click()}>导入配置</button>
                <button className="button" type="button" disabled={saving || dirty || deployingKeys.length > 0} onClick={() => transferConfig()}>导出配置</button>
                {!distribution.desktop && <label className="settings-checkbox"><input type="checkbox" checked={includeSecrets} disabled={saving} onChange={event => setIncludeSecrets(event.target.checked)}/>导出包含密钥（明文）</label>}
              </div>
            </section>}
            {error && <div className="settings-error settings-message" role="alert">{error}</div>}
            {success && <div className="settings-success settings-message" role="status"><Check size={14}/>{success}</div>}
            {tab === 'security' && <>
              <div className="settings-section-heading"><span>设置页访问</span><h2>{auth.enabled ? '修改访问密码' : '设置访问密码'}</h2><p>密码用于解锁系统设置。保存后所有已登录的设置会话将退出，请使用新密码重新登录。</p></div>
              {dirty && <p className="settings-note">其他设置有尚未保存的修改，请返回对应分类保存后再修改密码。</p>}
              <div className="settings-fields">
                {auth.enabled && <label className="settings-field settings-field-wide"><span>当前密码</span><input aria-label="当前密码" type="password" autoComplete="current-password" maxLength={8192} value={passwordDraft.currentPassword} disabled={saving} onChange={event => setPasswordDraft(current => ({...current, currentPassword: event.target.value}))}/></label>}
                <label className="settings-field settings-field-wide"><span>新密码</span><input aria-label="新密码" type="password" autoComplete="new-password" minLength={8} maxLength={128} placeholder="8 至 128 个字符" value={passwordDraft.newPassword} disabled={saving} onChange={event => setPasswordDraft(current => ({...current, newPassword: event.target.value}))}/></label>
                <label className="settings-field settings-field-wide"><span>确认新密码</span><input aria-label="确认新密码" type="password" autoComplete="new-password" minLength={8} maxLength={128} value={passwordDraft.confirmPassword} disabled={saving} onChange={event => setPasswordDraft(current => ({...current, confirmPassword: event.target.value}))}/></label>
              </div>
            </>}
            {tab === 'tencent' && <><div className="settings-section-heading"><span>云服务连接</span><h2>腾讯云 COS 与语音识别</h2><p>语音识别先上传音频至 COS，再调用 ASR。存储桶地域请与实际存储桶保持一致。</p></div><div className="settings-fields">{field('TENCENT_SECRET_ID', 'SecretId')}{field('TENCENT_SECRET_KEY', 'SecretKey')}{field('COS_BUCKET', 'COS Bucket', {placeholder: '例如：bucket-name-1250000000'})}{field('COS_REGION', 'COS 地域', {placeholder: '例如：ap-guangzhou'})}{field('COS_OUTPUT_PREFIX', '工作流成果目录', {placeholder: 'liveworkflow/canvas', help: '所有工作流共用的 COS 根目录，自动按工作流和原素材归档。修改目录只影响后续上传，已有云端文件不迁移。'})}{field('TENCENT_REGION', '腾讯云 API 地域', {placeholder: '例如：ap-guangzhou'})}{field('ASR_ENGINE_MODEL_TYPE', 'ASR 识别引擎', {options: ASR_ENGINES})}</div><p className="settings-note">已保存的密钥不会返回浏览器；留空可保留原值。</p></>}
            {tab === 'asr' && <><div className="settings-section-heading"><span>语音转文字</span><h2>语音识别</h2><p>{edition === 'cloud' ? '音频在服务器上处理，通过腾讯云或阿里云完成识别。' : '选择默认识别来源，或在单个语音识别节点中覆盖。Whisper 在本机离线运行，输出字幕、文字稿与结构化转写。'}</p></div><div className="settings-fields">
              {field('ASR_PROVIDER', '默认识别来源', {options: [{value: 'local', label: '本地 · Whisper'}, {value: 'tencent', label: '腾讯云'}, {value: 'aliyun', label: '阿里云'}], help: '用于未指定来源的语音识别节点。已有节点的显式选择优先。'})}
              <label className="settings-field settings-field-wide"><span>财经热词库 · 腾讯云</span>
                <textarea aria-label="财经热词库" rows={5} style={{resize:'vertical',padding:10,font:'inherit',color:'inherit',background:'transparent',border:'1px solid #8793a655',borderRadius:8}} disabled={saving} maxLength={4000} placeholder={'科创板\n沪深三百\n马安强|8'} value={draft.settings.ASR_FINANCE_HOTWORDS || ''} onChange={event=>scalar('ASR_FINANCE_HOTWORDS',event.target.value)}/>
                <small>每行一个或用逗号分隔。默认权重 5，可填 1–11。节点同名词优先，合并后最多 128 个。仅在腾讯云识别时发送。</small>
              </label>
              {field('PYTHON_PATH', '本地识别 Python', {help: '填写安装了 faster-whisper 的 Python 可执行文件路径。'})}
              {field('WHISPER_MODEL_PATH', 'Whisper 模型目录', {help: '支持 Whisper Large-v2、Large 等 CTranslate2 格式；目录需包含 model.bin、config.json 和 tokenizer.json。识别时不下载模型，不上传音频。'})}
              {field('ASR_LOCAL_DEVICE', '本地识别默认设备', {options: [{value: 'auto', label: '自动'}, {value: 'cpu', label: 'CPU'}, {value: 'cuda', label: 'NVIDIA GPU · CUDA'}]})}
              {field('ASR_LOCAL_COMPUTE_TYPE', '本地识别默认精度', {options: ['default', 'int8', 'int8_float16', 'float16', 'float32'].map(value => ({value, label: value})), help: 'CPU 推荐 int8；GPU 需要 CUDA 12 与 cuDNN 9 运行库。'})}
              {field('ALIYUN_ASR_API_KEY', '阿里云 ASR API Key', {help: '已保存的密钥留空可保留原值。'})}{field('ALIYUN_ASR_BASE_URL', '阿里云 ASR 服务地址', {type: 'url', placeholder: SETTINGS_DEFAULTS.ALIYUN_ASR_BASE_URL})}{field('ALIYUN_ASR_MODEL', '阿里云 ASR 模型', {placeholder: SETTINGS_DEFAULTS.ALIYUN_ASR_MODEL})}
            </div></>}
            {tab === 'models' && <><div className="settings-section-heading"><span>模型与任务</span><h2>大模型连接</h2><p>先添加服务地址与模型，再为直播流程中的任务指定文本或图片模型。</p></div><div className="settings-source-list">{draft.modelSources.map((source, sourceIndex) => <section className="settings-source" key={source.id} data-settings-source-id={source.id}><header><Cpu size={16}/><strong>{source.name || `模型源 ${sourceIndex + 1}`}</strong><button type="button" className="settings-icon-button" disabled={saving} onClick={() => removeSource(source.id)} aria-label={`移除模型源 ${source.name}`} title="移除模型源"><Trash2 size={14}/></button></header><div className="settings-fields"><label className="settings-field"><span>模型源名称</span><input aria-label={`模型源名称 ${sourceIndex + 1}`} value={source.name} disabled={saving} maxLength={150} onChange={event => updateSource(source.id, {name: event.target.value})}/></label><label className="settings-field"><span>接口协议</span><select aria-label={`接口协议 ${sourceIndex + 1}`} value={source.protocol} disabled={saving} onChange={event => updateSource(source.id, {protocol: event.target.value})}>{PROTOCOLS.map(protocol => <option key={protocol.value} value={protocol.value}>{protocol.label}</option>)}</select></label><label className="settings-field settings-field-wide"><span>服务地址 Base URL</span><input type="url" aria-label={`服务地址 ${sourceIndex + 1}`} value={source.baseUrl || ''} placeholder="https://your-service.example/v1" autoComplete="off" disabled={saving} onChange={event => updateSource(source.id, {baseUrl: event.target.value})}/></label><label className="settings-field settings-field-wide"><span>API Key{savedSourceKeys[source.id] && <small>已保存</small>}</span><input type="password" aria-label={`API Key ${sourceIndex + 1}`} value={source.apiKey} placeholder={savedSourceKeys[source.id] ? '已保存，留空保留' : '填写此服务的 API Key'} autoComplete="new-password" disabled={saving} onChange={event => updateSource(source.id, {apiKey: event.target.value})}/></label></div><SourceCheck key={source.protocol+source.baseUrl} source={source} disabled={saving} update={patch=>updateSource(source.id,patch)}/><div className="settings-models"><div className="settings-models-title"><strong>可用模型</strong><small>模型 ID 与服务提供的名称一致</small></div>{!source.models.length && <p className="settings-empty-inline">添加模型后即可为任务选择它。</p>}{source.models.map((model, modelIndex) => <div className="settings-model-row" key={modelIndex} data-settings-model-row={modelIndex}><div className="settings-model-text"><label className="settings-field"><span>模型 ID</span><input aria-label={`${source.name} 模型 ID ${modelIndex + 1}`} value={model.id} disabled={saving} placeholder="填写模型 ID" onChange={event => updateModel(source.id, modelIndex, {id: event.target.value})}/></label><label className="settings-field"><span>显示名称</span><input aria-label={`${source.name} 模型名称 ${modelIndex + 1}`} value={model.label || ''} disabled={saving} placeholder="可选" onChange={event => updateModel(source.id, modelIndex, {label: event.target.value})}/></label></div><div className="settings-model-options"><span>能力</span>{MODEL_CAPABILITIES.map(([capability, label]) => <label key={capability} className="settings-checkbox"><input type="checkbox" checked={model.capabilities.includes(capability)} disabled={saving || (model.capabilities.length === 1 && model.capabilities.includes(capability))} onChange={event => updateModel(source.id, modelIndex, {capabilities: event.target.checked ? [...model.capabilities, capability] : model.capabilities.filter(item => item !== capability)})}/>{label}</label>)}<label className="settings-checkbox"><input type="checkbox" checked={Boolean(model.supportsReasoning)} disabled={saving} onChange={event => updateModel(source.id, modelIndex, {supportsReasoning: event.target.checked})}/>支持深度思考</label><button type="button" className="settings-icon-button" aria-label={`移除模型 ${model.id || modelIndex + 1}`} disabled={saving} onClick={() => updateSource(source.id, {models: source.models.filter((_, index) => index !== modelIndex)})}><Trash2 size={13}/></button></div><ModelCheck source={source} model={model} disabled={saving} update={patch=>updateModel(source.id,modelIndex,patch)}/></div>)}<button type="button" className="settings-add" disabled={saving} onClick={() => updateSource(source.id, {models: [...source.models, {id: '', label: '', capabilities: ['text'], supportsReasoning: false, detectionSource: 'manual', manualOverride: true}]})}><Plus size={13}/>添加模型</button></div></section>)}</div><button className="settings-add settings-add-source" type="button" disabled={saving} onClick={() => edit(current => ({...current, modelSources: [...current.modelSources, {id: uuid(), name: '新的模型源', protocol: 'openai-compatible', baseUrl: '', apiKey: '', models: [], advanced: {}}]}))}><Plus size={14}/>添加模型源</button><section className="settings-bindings"><h3>任务使用的模型</h3><p>通用 LLM 节点默认沿用分段总结，图片生成节点默认沿用配图生成。也可以在节点参数中单独选择模型。</p><div className="settings-fields">{tasks.map(task => {
              const binding = draft.taskBindings[task.key];
              const currentSource = draft.modelSources.find(source => source.id === binding?.sourceId);
              const currentModel = currentSource?.models.find(model => model.id === binding?.modelId);
              const choices = draft.modelSources.flatMap(source => source.models.filter(model => model.id.trim() && model.capabilities.includes(task.capability)).map(model => ({value: modelPair(source.id, model.id), label: `${source.name} / ${model.label || model.id}`})));
              return <div key={task.key} className="settings-binding-field"><label className="settings-field"><span>{task.label}<small>{task.capability === 'image' ? '图片' : '文本'}</small></span><select aria-label={`${task.label}使用的模型`} disabled={saving} value={binding ? modelPair(binding.sourceId, binding.modelId) : ''} onChange={event => bindTask(task, event.target.value)}><option value="">暂不绑定</option>{choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>{task.capability === 'text' && currentModel?.supportsReasoning && <label className="settings-field settings-reasoning"><span>思考模式</span><select aria-label={`${task.label}思考模式`} disabled={saving} value={binding.reasoningMode || 'normal'} onChange={event => edit(current => ({...current, taskBindings: {...current.taskBindings, [task.key]: {...binding, reasoningMode: event.target.value}}}))}><option value="normal">普通</option><option value="deep">深度思考</option></select></label>}</div>;
            })}</div></section></>}
            {tab === 'defaults' && <><div className="settings-section-heading"><span>处理参数</span><h2>节点的系统默认值</h2><p>节点未填写覆盖值时使用这里的设置；已经单独设置的节点参数继续保留。</p></div><div className="settings-fields">{DEFAULT_FIELDS.map(item => field(item.key, item.label, {...item, type: 'number'}))}{field('IMAGE_SIZE_COVER', '公众号配图尺寸', {placeholder: '1024x1024'})}{field('IMAGE_SIZE_IMAGE_ARTICLE', '生图文章配图尺寸', {placeholder: '1024x1536'})}</div></>}
            {edition!=='cloud' && <div hidden={tab !== 'tools'}><div className="settings-section-heading"><span>本地处理</span><h2>工具路径与音频降噪</h2><p>支持国内镜像、官方备用源和本地安装包导入，也可填写现有工具路径。</p></div>{distribution.desktop && tab==='tools' && <Environment/>}<ToolInstallerPanel onInstalled={toolInstalled} beforeInstall={beforeToolInstall} onActiveChange={deploymentActiveChange} onAuthRequired={() => setAuth({enabled: true, authenticated: false})} busy={saving}/></div>}
            {tab === 'tools' && <>{Object.keys(distribution.bundled || {}).length===3 &&
              <button type="button" className="button" disabled={saving || deployingKeys.length>0} onClick={()=>{
                edit(current=>({...current,settings:{...current.settings,...distribution.bundled}}));
                setSuccess('已填入内置 Python、Whisper Large-v2 和 FFmpeg 路径，请保存设置。');
              }}>使用内置识别环境</button>}<div className="tool-manual-heading"><h3>手动配置与降噪参数</h3><p>填写运行 LiveFlow 的机器上的可执行文件路径。下载部署成功时会自动填入对应路径。</p></div><div className="settings-fields">{field('FFMPEG_PATH', 'FFmpeg 路径', {placeholder: 'ffmpeg.exe 的完整路径'})}{field('CHROME_PATH', 'Chrome 路径', {placeholder: '用于将网页渲染为长图'})}{field('YTDLP_PATH', 'yt-dlp 路径')}{field('PYTHON_PATH', 'Python 路径', {placeholder: SETTINGS_DEFAULTS.PYTHON_PATH})}{field('WHISPER_MODEL_PATH', 'Whisper 模型路径', {help: '填写已下载到运行 LiveFlow 的机器上的 Whisper 模型目录。'})}{field('PYANNOTE_MODEL_PATH', 'Pyannote 模型路径', {help: '填写本地说话人区分模型路径。'})}{field('RNNOISE_MODEL_PATH', 'RNNoise 模型路径', {help: '项目已内置 RNNoise 模型，留空即可使用。'})}{field('AUDIO_DENOISE_ENGINE', '优先降噪引擎', {options: [{value: 'rnnoise', label: 'RNNoise（失败时回退 afftdn）'}, {value: 'deepfilter', label: 'DeepFilterNet'}]})}{field('AUDIO_DENOISE_MIX', 'RNNoise 混合强度', {type: 'number', min: -1, max: 1, step: 0.05})}{field('DEEPFILTER_BIN', 'DeepFilterNet 路径')}</div></>}
          </div></div>
        <footer className="settings-footer"><span>{tab==='lan' ? '共享开关即时生效' : deployingKeys.length ? '本地工具部署中' : dirty ? '有尚未保存的修改' : '配置已同步'}<small>{tab==='lan' ? '关闭 LiveFlow 后自动停止共享。' : tab === 'security' ? '修改密码后需重新登录。' : deployingKeys.length ? '完成后自动保存路径，其他修改会继续保留。' : '保存后供下一次节点运行使用。'}</small></span><button type="button" className="button" onClick={requestClose} disabled={saving}>关闭</button><button className="button primary" type="submit" disabled={tab==='lan' || tab==='package' || saving || deployingKeys.length > 0 || (tab === 'security' ? dirty || !passwordDraft.newPassword || !passwordDraft.confirmPassword || auth.enabled && !passwordDraft.currentPassword : !dirty)}>{saving ? <LoaderCircle size={14} className="status-spinner"/> : <Save size={14}/>} {saving ? '保存中…' : tab === 'security' ? '保存密码' : '保存设置'}</button></footer>
      </form>}
    </section>
  </div>;
}

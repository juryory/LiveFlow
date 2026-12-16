import React, {useEffect, useRef, useState} from 'react';
import {Save, RotateCcw, SlidersHorizontal} from 'lucide-react';
import './parameters.css';

export default function ParameterEditor({script, parameters = {}, busy, onSave, onDirtyChange, promptEditToken}) {
  const [draft, setDraft] = useState(parameters);
  const [error, setError] = useState('');
  const draftRef = useRef(parameters);
  const parametersRef = useRef(parameters);
  const formRef = useRef(null);
  const promptEditRef = useRef(null);
  parametersRef.current = parameters;
  const fields = script?.parameters || [];
  const optionalInput = script?.inputs?.some(port => port.optional);
  const dirty = JSON.stringify(draft) !== JSON.stringify(parameters);
  useEffect(() => {draftRef.current = parameters; setDraft(parameters); setError(''); onDirtyChange?.(false);}, [script?.key, JSON.stringify(parameters)]);
  useEffect(() => {onDirtyChange?.(JSON.stringify(draftRef.current) !== JSON.stringify(parametersRef.current));}, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const change = (key, value) => {
    setError('');
    const next = {...draftRef.current};
    if (value === '' && !fields.find(field=>field.key===key)?.allowEmpty) delete next[key]; else next[key] = value;
    draftRef.current = next;
    setDraft(next);
    onDirtyChange?.(JSON.stringify(next) !== JSON.stringify(parametersRef.current));
  };
  const editPrompt = () => {
    const field = fields.find(field => field.key === 'prompt');
    if (!field || busy) return;
    if (!draftRef.current.prompt) {
      const template = script?.promptPreview?.defaultPrompt || field.default || '';
      if (template) change('prompt', template);
    }
    requestAnimationFrame(() => {
      const input = formRef.current?.querySelector('textarea[data-field-key="prompt"]');
      input?.focus(); input?.scrollIntoView({block: 'nearest'});
    });
  };
  useEffect(() => {
    if (!promptEditToken || promptEditRef.current === promptEditToken) return;
    promptEditRef.current = promptEditToken;
    editPrompt();
  }, [promptEditToken]);
  const restore = () => {
    draftRef.current = {};
    setDraft({});
    setError('');
    onDirtyChange?.(JSON.stringify({}) !== JSON.stringify(parametersRef.current));
  };
  const save = (event) => {
    event.preventDefault();
    const result = {};
    const currentDraft = draftRef.current;
    for (const field of fields) {
      if (!Object.hasOwn(currentDraft,field.key)) continue;
      const raw = currentDraft[field.key];
      if (field.type === 'number') {
        const value = Number(raw);
        if (!Number.isFinite(value) || (field.min != null && value < field.min) || (field.max != null && value > field.max) || (field.step === 1 && !Number.isInteger(value))) {
          setError(`${field.label}请填写 ${field.min ?? '有效数字'} 至 ${field.max ?? '允许范围'} 内的${field.step === 1 ? '整数' : '数值'}`);
          return;
        }
        result[field.key] = value;
      } else result[field.key] = raw;
    }
    onSave(result);
    draftRef.current = result;
    setDraft(result);
    onDirtyChange?.(false);
  };
  if (!fields.length) return <div className="parameter-empty"><SlidersHorizontal size={17}/><p>此节点按固定规则处理，无需配置参数。</p></div>;
  return <form ref={formRef} className="parameter-editor" onSubmit={save}>
    <p className="parameter-intro">{optionalInput ? '可在下方填写内容直接运行，也可连接文档作为输入。留空项按字段说明处理。' : '参数仅作用于此节点。留空沿用系统设置。'}修改后当前节点及下游将标记为待更新。</p>
    {fields.map(field => {
      const inherited = !Object.hasOwn(draft,field.key);
      const defaultLabel = field.type === 'select' ? (field.options?.find(option => option.value === field.default)?.label || field.default) : field.default;
      const emptyOption = field.type === 'select' && field.options?.find(option => option.value === '');
      const inheritedLabel = emptyOption?.label || `系统默认${defaultLabel !== undefined && defaultLabel !== '' ? `（${defaultLabel}）` : ''}`;
      return <label className="parameter-field" key={field.key}>
        <span><strong>{field.label}</strong><small>{inherited ? optionalInput && field.type === 'textarea' && !field.default ? '未填写' : '沿用默认' : '自定义'}</small></span>
        {field.key === 'prompt' && <button type="button" className="parameter-edit-template" disabled={busy} onClick={editPrompt}>{inherited ? '从当前提示词开始编辑' : '编辑提示词'}</button>}
        {field.type === 'select' ? <select aria-label={field.label} value={draft[field.key] ?? ''} disabled={busy} onChange={event => change(field.key,event.target.value)}>
          <option value="">{inheritedLabel}</option>
          {field.options?.filter(option => option.value !== '').map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select> : field.type === 'textarea' ? <textarea data-field-key={field.key} aria-label={field.label} spellCheck={false} maxLength={field.maxLength} value={draft[field.key] ?? ''} placeholder={field.placeholder ?? (field.key === 'prompt' && script?.promptPreview?.defaultPrompt ? script.promptPreview.defaultPrompt : field.default ? String(field.default) : optionalInput ? `请输入${field.label}` : '留空沿用系统默认')} disabled={busy} onChange={event => change(field.key,event.target.value)}/> : <input
          aria-label={field.label} type="number" min={field.min} max={field.max} step={field.step || 'any'}
          value={draft[field.key] ?? ''} placeholder={`系统默认：${defaultLabel ?? ''}`} disabled={busy}
          onChange={event => change(field.key,event.target.value)}
        />}
        {field.help && <p>{field.help}</p>}
      </label>;
    })}
    {error&&<p className="inline-error" role="alert">{error}</p>}
    <div className="parameter-actions"><button className="button" type="button" disabled={busy || !Object.keys(draft).length} onClick={restore}><RotateCcw size={13}/>恢复默认</button><button className="button primary" type="submit" disabled={busy||!dirty}><Save size={13}/>保存参数</button></div>
  </form>;
}

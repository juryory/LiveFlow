import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {ListChecks, X} from 'lucide-react';
import {projectPath, request} from './api';
import './task-center.css';

const labels = {running:'运行中', queued:'排队中', review:'待审核', failed:'失败', completed:'已完成', cancelled:'已停止', stale:'待更新'};
const active = task => ['running','queued'].includes(task.status);

export function TaskCenter({latest, current, disabled, onOpen, onDelete}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState({tasks: []});
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState('');
  useEffect(() => {
    let disposed = false, timer;
    async function poll() {
      let delay = 15000;
      try {
        const next = await request('/tasks');
        if (disposed) return;
        setData(next);
        setOffline('');
        if (next.tasks.some(active)) delay = open ? 1200 : 3500;
      } catch (failure) {
        if (!disposed) setOffline(failure.message);
      }
      if (!disposed) timer = setTimeout(poll, delay);
    }
    poll();
    return () => {disposed = true; clearTimeout(timer);};
  }, [open, latest, refresh, current?.id, current?.run?.status]);

  async function act(id, cancel = false) {
    setPending(true);
    setError('');
    try {
      if (cancel) await request(projectPath(id) + '/cancel', {method:'POST', body:'{}'});
      else {await onOpen(id, id === current?.snapshot?.sourceId); setOpen(false);}
    } catch (failure) {setError(failure.message);}
    finally {setPending(false); setRefresh(n => n + 1);}
  }
  async function remove(task) {
    if (!window.confirm(`永久删除任务「${task.name}」及其本地素材、运行记录和成果？原画布、其他任务和云盘文件会保留。此操作无法撤销。`)) return;
    setPending(true);
    setError('');
    try {
      await onDelete(task);
      setData(value => ({...value, tasks: value.tasks.filter(item => item.id !== task.id)}));
    } catch (failure) {setError(failure.message);}
    finally {setPending(false); setRefresh(n => n + 1);}
  }
  const count = data.tasks.filter(active).length;
  const close = () => {if (!pending) setOpen(false);};
  return <>
    <button className="button" onClick={() => {setError(''); setOpen(true);}}>
      <ListChecks size={15}/>任务中心{count > 0 && <strong className="accent">{count}</strong>}
    </button>
    {open && createPortal(<div className="modal-overlay" onClick={close} onKeyDown={e => {if (e.key === 'Escape') close();}}>
      <section className="modal product-modal task-center" role="dialog" aria-modal="true" aria-label="任务中心" onClick={e => e.stopPropagation()}>
        <button autoFocus className="close" aria-label="关闭任务中心" onClick={close}><X size={20}/></button>
        <h2>任务中心</h2>
        <p>{data.tasks.filter(t => t.status === 'running').length} 个运行中 · {data.tasks.filter(t => t.status === 'queued').length} 个排队
          {data.limit && ' · 最多同时运行 ' + data.limit + ' 个任务'} · 最新提交在前</p>
        {current?.snapshot && <button className="button" disabled={disabled || pending} onClick={() => act(current.snapshot.sourceId)}>返回原画布</button>}
        {(error || offline) && <p role="alert" className="inline-error">{error || offline}</p>}
        {!data.tasks.length && !offline && <p>点击「运行工作流」后，可在这里查看每次运行的进度和成果。</p>}
        {data.tasks.map(task => <article key={task.id}>
          <div>
            <strong>{task.name}</strong>
            <small>{new Date(task.createdAt).toLocaleString('zh-CN')} · {labels[task.status]} · 节点进度 {task.completed}/{task.total}</small>
            {task.status === 'running' && <progress value={task.completed} max={task.total || 1}/>}
            {task.status === 'running' && <small>{task.stage}</small>}
            {task.status === 'failed' && <small className="inline-error">{task.error}</small>}
          </div>
          <aside>
            <button className="button" disabled={disabled || pending} onClick={() => act(task.id)}>{task.status === 'completed' ? '查看成果' : '查看任务'}</button>
            {active(task) && <button className="button" disabled={pending} onClick={() => act(task.id, true)}>{task.status === 'queued' ? '取消排队' : '停止'}</button>}
            {!active(task) && <button className="button" disabled={pending || disabled} onClick={() => remove(task)}>删除任务</button>}
          </aside>
        </article>)}
      </section>
    </div>, document.body)}
  </>;
}

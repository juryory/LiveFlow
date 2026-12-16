import React, {useEffect, useRef, useState} from 'react';
import {LoaderCircle} from 'lucide-react';
import './archive-link.css';

/** Validate before handing a large streamed download to the browser. */
export default function ArchiveLink({href, children, ...props}) {
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const controllerRef = useRef(null), aliveRef = useRef(true), pendingRef = useRef(false);
  useEffect(() => {aliveRef.current = true; return () => {aliveRef.current = false; controllerRef.current?.abort();};}, []);
  const start = async event => {
    event.preventDefault();
    if (pendingRef.current) return;
    pendingRef.current = true; setChecking(true); setError('');
    const controller = new AbortController(); controllerRef.current = controller;
    try {
      const response = await fetch(href, {method: 'HEAD', signal: controller.signal});
      if (!response.ok) throw new Error(response.status === 404 ? '部分文件或版本已变更，请刷新后重试。' : `暂时无法打包文件（${response.status}），请检查文件后重试。`);
      if (!response.headers.get('content-type')?.includes('application/zip')) throw new Error('未能准备好下载文件，请刷新后重试。');
      if (!aliveRef.current) return;
      const anchor = document.createElement('a'); anchor.href = href; anchor.download = typeof props.download === 'string' ? props.download : '';
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
    } catch (failure) {if (aliveRef.current && failure.name !== 'AbortError') setError(failure.message || '打包下载失败，请重试。');}
    finally {pendingRef.current = false; if (aliveRef.current) setChecking(false);}
  };
  return <><a {...props} href={href} onClick={start} aria-busy={checking} aria-disabled={checking || undefined}>{checking ? <LoaderCircle size={13} className="status-spinner"/> : null}{children}</a>{error && <small className="archive-download-error" role="alert">{error}</small>}</>;
}

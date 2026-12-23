import React, {useEffect, useState} from 'react';
import {Link2} from 'lucide-react';
import {request} from './api';

export function formatDuration(seconds) {
  const value = Math.max(1, Math.floor(Number(seconds) || 0));
  if (value >= 86400 && value % 86400 === 0) return `${value / 86400} 天`;
  if (value >= 3600 && value % 3600 === 0) return `${value / 3600} 小时`;
  if (value >= 60 && value % 60 === 0) return `${value / 60} 分钟`;
  return `${value} 秒`;
}

export default function CosShare({objectKey, bucket, region, disabled}) {
  const [status,setStatus] = useState('');
  const [validFor,setValidFor] = useState('7 天');
  const busy = status === '生成中…';
  useEffect(() => {
    if (!status || busy) return;
    const timer = setTimeout(() => setStatus(''), 3000);
    return () => clearTimeout(timer);
  }, [status,busy]);
  async function copy() {
    setStatus('生成中…');
    try {
      const query = new URLSearchParams({key:objectKey,share:'1'});
      if (bucket) {query.set('bucket',bucket);query.set('region',region);}
      const {url, expires} = await request('/cos/link?' + query);
      const duration = formatDuration(expires || 604800);
      setValidFor(duration);
      try {
        await navigator.clipboard.writeText(url);
        setStatus(`已复制 · ${duration}有效`);
      } catch {
        window.prompt(`请手动复制公网链接，持有者可在 ${duration}内访问文件`,url);
        setStatus('');
      }
    } catch (error) {
      setStatus('');
      window.alert(error.message);
    }
  }
  return <button type="button" className="button" disabled={disabled || busy}
    title={`任何持有链接的人均可在 ${validFor}内访问此文件`} onClick={copy}>
    <Link2 size={14}/>{status || '复制公网链接'}
  </button>;
}

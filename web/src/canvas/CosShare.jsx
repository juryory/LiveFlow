import React, {useEffect, useState} from 'react';
import {Link2} from 'lucide-react';
import {request} from './api';

export default function CosShare({objectKey, bucket, region, disabled}) {
  const [status,setStatus] = useState('');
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
      const {url} = await request('/cos/link?' + query);
      try {
        await navigator.clipboard.writeText(url);
        setStatus('已复制 · 15 分钟有效');
      } catch {
        window.prompt('请手动复制公网链接，持有者可在 15 分钟内访问文件',url);
        setStatus('');
      }
    } catch (error) {
      setStatus('');
      window.alert(error.message);
    }
  }
  return <button type="button" className="button" disabled={disabled || busy}
    title="任何持有链接的人均可在 15 分钟内访问此文件" onClick={copy}>
    <Link2 size={14}/>{status || '复制公网链接'}
  </button>;
}

import React from 'react';
import CosShare from './CosShare';
export default function CosStatus({asset, busy, onUpload}) {
  if (!asset || asset.url) return null;
  const cloud = asset.cos;
  const key = !asset.collection && cloud?.status === 'completed' && cloud.completedKeys?.[0];
  const labels = {completed: '已上传 COS', uploading: `正在上传 COS · ${cloud?.progress || 0}%`, failed: 'COS 上传失败', stale: '本地已修改', deleted: '云端文件已删除'};
  return <div className="cos-status">
    <strong>{asset.name}</strong>
    <span title={cloud?.destination}>{labels[cloud?.status] || '仅保存在本地'}</span>
    {cloud?.error && <small>{cloud.error}</small>}
    {cloud?.destination && <small className="cos-path">{cloud.bucket}/{key || cloud.destination}</small>}
    {key && <CosShare key={key} objectKey={key} bucket={cloud.bucket} region={cloud.region} disabled={busy}/>}
    {onUpload && cloud?.status !== 'completed' && <button type="button" className="button" disabled={busy} onClick={() => onUpload([asset.id]).catch(() => {})}>{cloud?.status === 'failed' ? '重试上传 COS' : '上传 COS'}</button>}
  </div>;
}

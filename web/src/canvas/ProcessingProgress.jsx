import React, { useId } from 'react';
import { LoaderCircle } from 'lucide-react';
import './progress.css';

const ITEM_STATUS_LABELS = {queued: '等待中', running: '处理中', completed: '已完成', failed: '失败'};

function formatTime(seconds) {
  const value = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor(value / 60) % 60;
  const remainder = value % 60;
  return `${hours ? `${hours}:` : ''}${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`;
}

/** Display only measured progress; opaque providers never get an invented percentage. */
export default function ProcessingProgress({ status, progress, compact = false, fallbackStage = '执行中' }) {
  const labelId = useId();
  const value = progress || {};
  const items = Array.isArray(value.items) ? value.items.slice(0, 200).filter(item => item
    && Number.isSafeInteger(item.index) && item.index >= 0 && typeof item.label === 'string'
    && Object.hasOwn(ITEM_STATUS_LABELS, item.status)) : [];
  if (status !== 'running' && !(items.length && ['completed', 'failed', 'cancelled', 'stale'].includes(status))) return null;
  const running = status === 'running';
  const batchItems = value.progressBasis === 'batch-items' || items.length > 0;
  const itemCounts = items.reduce((counts, item) => ({...counts, [item.status]: counts[item.status] + 1}),
    {queued: 0, running: 0, completed: 0, failed: 0});
  const itemLabel = item => !running && item.status === 'queued' ? '未处理' : !running && item.status === 'running' ? '未完成' : ITEM_STATUS_LABELS[item.status];
  const stage = value.stage || fallbackStage;
  const hasPercent = value.mode === 'percent' && Number.isFinite(value.percent);
  const audioPieces = value.progressBasis === 'completed-audio';
  const percent = hasPercent ? status === 'completed' ? 100 : audioPieces
    ? Math.max(0, Math.min(99.9, Math.floor(value.percent * 10) / 10))
    : Math.max(0, Math.min(99, Math.floor(value.percent))) : null;
  const hasStages = value.mode === 'stages';
  const total = Number.isInteger(value.total) && value.total > 0 ? value.total : null;
  const hasCompleted = Number.isFinite(value.completed);
  const completed = hasCompleted
    ? Math.max(0, Math.min(total ?? Infinity, Math.floor(value.completed))) : 0;
  const hasStageCount = hasStages && total !== null && hasCompleted;
  const indeterminate = !hasPercent && !hasStageCount;
  const hasTime = Number.isFinite(value.processedSeconds) && Number.isFinite(value.totalSeconds) && value.totalSeconds > 0;
  const countLabel = hasStages || audioPieces || batchItems ? hasCompleted ? `已完成 ${completed}${total !== null ? ` / ${total}` : ''} ${audioPieces ? '片段' : batchItems ? '份文件' : '分片'}`
    : items.length ? `已完成 ${itemCounts.completed} / ${items.length} 份文件` : '等待分片状态' : '';
  const valueText = hasPercent ? `${stage}，${percent}%` : hasStages ? `${stage}，${countLabel}` : `${stage}，处理中`;

  if (compact && !running && items.length) return <div className="processing-batch-summary" aria-label="文件处理结果">
    <span>完成 {itemCounts.completed} / {total ?? items.length} 份</span>
    {itemCounts.failed > 0 && <span className="has-failed">失败 {itemCounts.failed}</span>}
    {itemCounts.queued + itemCounts.running > 0 && <span>未完成 {itemCounts.queued + itemCounts.running}</span>}
  </div>;

  return <section className={`processing-progress ${compact ? 'processing-compact' : ''}`} data-progress-state={status} data-progress-mode={hasPercent ? 'percent' : hasStages ? 'stages' : 'indeterminate'}>
    <div className="processing-heading">
      <span id={labelId} className="processing-stage" title={stage}>
        {running && !hasPercent && <LoaderCircle size={11} className="status-spinner" />}{stage}
      </span>
      <strong className="processing-value">{hasPercent ? `${percent}%` : batchItems ? '文件进度' : hasStages ? '分片进度' : '处理中'}</strong>
    </div>
    <div
      className={`processing-track ${indeterminate ? 'processing-indeterminate' : ''} ${hasStageCount && total <= 12 ? 'processing-segmented' : ''}`}
      role="progressbar" aria-labelledby={labelId} aria-valuetext={valueText}
      aria-valuemin={0} aria-valuemax={hasStageCount ? total : 100}
      aria-valuenow={hasPercent ? percent : hasStageCount ? completed : undefined}
    >
      {hasStageCount && total <= 12
        ? Array.from({ length: total }, (_, index) => <span key={index} className={`processing-segment ${index < completed ? 'complete' : index === completed ? 'active' : ''}`} />)
        : <span className="processing-fill" style={indeterminate ? undefined : { width: `${hasPercent ? percent : completed / total * 100}%` }} />}
    </div>
    {(hasStages || audioPieces || batchItems || hasTime || value.engine) && <div className="processing-metadata">
      {(hasStages || audioPieces || batchItems) && <span>{countLabel}</span>}
      {hasTime && <span>{formatTime(value.processedSeconds)} / {formatTime(value.totalSeconds)}</span>}
      {value.engine && <span className="processing-engine" title={value.engine}>{value.engine}</span>}
    </div>}
    {items.length > 0 && <div className="processing-item-counts" aria-label="文件状态统计">
      <span>{running ? '等待' : '未处理'} {itemCounts.queued}</span><span>{running ? '处理中' : '未完成'} {itemCounts.running}</span><span>完成 {itemCounts.completed}</span>
      {itemCounts.failed > 0 && <span className="has-failed">失败 {itemCounts.failed}</span>}
    </div>}
    {!compact && items.length > 0 && <details className="processing-items nodrag nowheel">
      <summary>{status === 'stale' ? '上次逐项状态' : '查看逐项状态'}<span>{items.length} 份{total > items.length ? ` / 共 ${total} 份` : ''}</span></summary>
      <ul aria-label="文件逐项处理状态">{items.map((item, index) => <li data-item-status={item.status} key={`${item.index}-${index}`}>
        <span className="processing-item-label" title={item.label}>{item.label}</span><span className="processing-item-status">{itemLabel(item)}</span>
      </li>)}</ul>
    </details>}
    {audioPieces && <p className="processing-detail">按完成的音频时长更新{Number.isFinite(value.segmentSeconds) ? ` · 每片最多 ${value.segmentSeconds} 秒` : ''}。</p>}
    {value.detail && (!compact || !batchItems) && <p className="processing-detail" title={value.detail}>{value.detail}</p>}
  </section>;
}

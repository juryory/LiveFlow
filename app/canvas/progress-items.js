const STATUSES = new Set(['queued', 'running', 'completed', 'failed']);

/** Bound persisted/public progress to labels and states, never provider output. */
function normalizeProgressItems(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  return value.slice(0, 200).flatMap(item => {
    if (!item || !Number.isSafeInteger(item.index) || item.index < 0 || seen.has(item.index)
      || typeof item.label !== 'string' || !item.label.trim() || !STATUSES.has(item.status)) return [];
    seen.add(item.index);
    return [{index: item.index, label: item.label.trim().slice(0, 200), status: item.status}];
  });
}

module.exports = {normalizeProgressItems};

export const THEME_MODE_KEY = 'liveflow-theme-mode';

export function normalizeThemeMode(value) {
  return value === 'light' || value === 'dark' ? value : 'auto';
}

export function readThemeMode(storage) {
  try { return normalizeThemeMode(storage.getItem(THEME_MODE_KEY)); } catch { return 'auto'; }
}

export function resolveTheme(mode, date = new Date()) {
  if (mode === 'light' || mode === 'dark') return mode;
  return date.getHours() >= 7 && date.getHours() < 19 ? 'light' : 'dark';
}

export function nextThemeCheck(date = new Date()) {
  const next = new Date(date);
  const hour = date.getHours();
  if (hour < 7) next.setHours(7, 0, 0, 0);
  else if (hour < 19) next.setHours(19, 0, 0, 0);
  else { next.setDate(next.getDate() + 1); next.setHours(7, 0, 0, 0); }
  // Recheck at least once a minute, including after a local clock/timezone change.
  return Math.max(1, Math.min(60000, next.getTime() - date.getTime()));
}

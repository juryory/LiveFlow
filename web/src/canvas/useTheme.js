import {useEffect, useState} from 'react';
import {THEME_MODE_KEY, normalizeThemeMode, readThemeMode, resolveTheme, nextThemeCheck} from './theme.mjs';

export default function useTheme() {
  const [mode, setMode] = useState(() => {
    try { return readThemeMode(window.localStorage); } catch { return 'auto'; }
  });
  const [theme, setTheme] = useState(() => resolveTheme(mode));

  useEffect(() => {
    try { window.localStorage.setItem(THEME_MODE_KEY, mode); } catch { /* Theme still works without storage. */ }
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      const now = new Date();
      const actualTheme = resolveTheme(mode, now);
      document.documentElement.dataset.theme = actualTheme;
      document.documentElement.style.colorScheme = actualTheme;
      setTheme(actualTheme);
      if (mode === 'auto') timer = setTimeout(refresh, nextThemeCheck(now));
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [mode]);

  useEffect(() => {
    const sync = event => {
      if (event.key === THEME_MODE_KEY || event.key === null) setMode(normalizeThemeMode(event.newValue));
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  return {theme, themeMode: mode, setThemeMode: setMode};
}

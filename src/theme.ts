import { useEffect, useState } from 'react';
const media = window.matchMedia('(prefers-color-scheme: dark)');
type Mode = 'auto' | 'dark' | 'light';
export function useTheme() {
  const [mode, setMode] = useState<Mode>(
    () => (localStorage.getItem('pdfone-appearance') as Mode) || 'auto',
  );
  const [dark, setDark] = useState(media.matches);
  useEffect(() => {
    const update = () => setDark(media.matches);
    const storage = () => setMode((localStorage.getItem('pdfone-appearance') as Mode) || 'auto');
    media.addEventListener('change', update);
    window.addEventListener('storage', storage);
    return () => {
      media.removeEventListener('change', update);
      window.removeEventListener('storage', storage);
    };
  }, []);
  const theme = mode === 'auto' ? (dark ? 'dark' : 'light') : mode;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return {
    mode,
    theme,
    changeMode: (v: Mode) => {
      localStorage.setItem('pdfone-appearance', v);
      setMode(v);
    },
  };
}

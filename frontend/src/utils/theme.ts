export type StudioTheme = 'light' | 'dark';

const STORAGE_KEY = 'ecomflow_theme';

export function getInitialTheme(): StudioTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage?.getItem(STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  return 'light';
}

export function applyTheme(theme: StudioTheme): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'dark');
    root.style.colorScheme = theme;
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage write errors.
    }
  }
}

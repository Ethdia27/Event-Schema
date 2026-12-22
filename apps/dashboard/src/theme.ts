export type Theme = 'system' | 'light' | 'dark';

const KEY = 'eventschema.theme';
const isDark = window.matchMedia('(prefers-color-scheme: dark)');

export const savedTheme = (): Theme => (localStorage.getItem(KEY) as Theme | null) ?? 'system';
export function applyTheme(theme: Theme): void {
  localStorage.setItem(KEY, theme);
  document.documentElement.dataset.theme = theme === 'system' ? (isDark.matches ? 'dark' : 'light') : theme;
}
isDark.addEventListener('change', () => applyTheme(savedTheme()));

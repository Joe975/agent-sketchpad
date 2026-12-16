// Colour theme: dark unless the viewer picked light. Stored per browser.
const KEY = 'sketchpad.theme';

/** The theme to use for a stored value. Anything but 'light' means dark. */
export function resolveTheme(stored) {
  return stored === 'light' ? 'light' : 'dark';
}

export function readTheme() {
  try {
    return resolveTheme(localStorage.getItem(KEY));
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', theme === 'dark' ? '#111318' : '#f7f5f0');
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Private mode or blocked storage: the choice lasts until reload.
  }
}

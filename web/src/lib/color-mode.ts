import { useSyncExternalStore } from 'react';

export type ColorModePreference = 'system' | 'light' | 'dark';
export type ResolvedColorMode = 'light' | 'dark';

const STORAGE_KEY = 'ohmyapi:color-mode';
const DARK_QUERY = '(prefers-color-scheme: dark)';
const THEME_COLORS = { light: '#ffffff', dark: '#0f0f11' } as const;

export type ColorModeLabels = Record<ColorModePreference, string>;

export const colorModeLabelSets = [
  { system: '跟随系统', light: '亮色', dark: '暗色' },
  { system: '跟随系统', light: '月之亮面', dark: '月之暗面' },
  { system: 'Terra', light: 'Sol', dark: 'Luna' },
] as const satisfies readonly ColorModeLabels[];

export function pickColorModeLabels(): ColorModeLabels {
  return colorModeLabelSets[Math.floor(Math.random() * colorModeLabelSets.length)] ?? colorModeLabelSets[0];
}

const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function isPreference(value: string | null): value is ColorModePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

export function getColorModePreference(): ColorModePreference {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isPreference(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function resolveColorMode(preference: ColorModePreference = getColorModePreference()): ResolvedColorMode {
  if (preference === 'light' || preference === 'dark') return preference;
  return window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light';
}

export function applyColorMode(preference: ColorModePreference = getColorModePreference()): ResolvedColorMode {
  const resolved = resolveColorMode(preference);
  const dark = resolved === 'dark';
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[resolved]);
  return resolved;
}

export function setColorModePreference(preference: ColorModePreference) {
  try {
    if (preference === 'system') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, preference);
  } catch {
    // 忽略隐私模式或禁用存储时的写入异常，仅在当前会话生效。
  }
  applyColorMode(preference);
  notify();
}

let mediaBound = false;
function bindExternalListeners() {
  if (mediaBound || typeof window === 'undefined') return;
  mediaBound = true;
  window.matchMedia(DARK_QUERY).addEventListener('change', () => {
    if (getColorModePreference() === 'system') {
      applyColorMode('system');
      notify();
    }
  });
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY || event.key === null) {
      applyColorMode();
      notify();
    }
  });
}

function subscribe(listener: () => void) {
  bindExternalListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let cachedSnapshot = `${getColorModePreference()}:${resolveColorMode()}`;
function getSnapshot() {
  const next = `${getColorModePreference()}:${resolveColorMode()}`;
  if (next !== cachedSnapshot) cachedSnapshot = next;
  return cachedSnapshot;
}

export function useColorMode() {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot);
  const [preference, resolved] = snapshot.split(':') as [ColorModePreference, ResolvedColorMode];
  return { preference, resolved, setPreference: setColorModePreference };
}

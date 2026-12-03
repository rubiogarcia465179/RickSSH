// App themes: the colours of the whole window (panels, tabs, dialogs), not only the terminal.
import type { ITheme } from '@xterm/xterm';

export interface AppTheme {
  name: string;
  /** Window background and terminals. */
  bg: string;
  /** Side panels, tab bar, status bar. */
  bg1: string;
  /** Buttons, inputs, pane title bars. */
  bg2: string;
  /** Hover and selected items. */
  bg3: string;
  /** Borders and separators. */
  line: string;
  text: string;
  muted: string;
  accent: string;
}

export const APP_THEMES: AppTheme[] = [
  { name: 'Midnight', bg: '#0f1115', bg1: '#151821', bg2: '#1b1f2a', bg3: '#242a38', line: '#2a3040', text: '#d8dee9', muted: '#8a93a6', accent: '#40c4a0' },
  { name: 'Ocean', bg: '#0b1622', bg1: '#0f1d2c', bg2: '#142638', bg3: '#1c3248', line: '#22405a', text: '#d6e4f0', muted: '#7f97ad', accent: '#4aa8ff' },
  { name: 'Forest', bg: '#0e1410', bg1: '#131b16', bg2: '#18231c', bg3: '#213026', line: '#28392d', text: '#dce8dc', muted: '#86a08b', accent: '#7bc96f' },
  { name: 'Sunset', bg: '#17111a', bg1: '#1e1622', bg2: '#271c2c', bg3: '#33243a', line: '#3d2c45', text: '#f0e1e6', muted: '#a88f9f', accent: '#ff8a5c' },
  { name: 'Graphite', bg: '#141414', bg1: '#1b1b1b', bg2: '#232323', bg3: '#2e2e2e', line: '#363636', text: '#e6e6e6', muted: '#9a9a9a', accent: '#e0b04a' },
  { name: 'Daylight', bg: '#ffffff', bg1: '#f4f5f7', bg2: '#eaedf1', bg3: '#dfe4ea', line: '#d0d6de', text: '#1f2430', muted: '#5c6779', accent: '#0f8f74' },
];

export const THEME_FIELDS: [keyof Omit<AppTheme, 'name'>, string][] = [
  ['bg', 'Background'],
  ['bg1', 'Panels'],
  ['bg2', 'Buttons & inputs'],
  ['bg3', 'Hover & selected'],
  ['line', 'Borders'],
  ['text', 'Text'],
  ['muted', 'Secondary text'],
  ['accent', 'Accent'],
];

export function findAppTheme(name: string, custom: AppTheme[]): AppTheme {
  return custom.find((t) => t.name === name) ?? APP_THEMES.find((t) => t.name === name) ?? APP_THEMES[0];
}

/** Relative luminance (WCAG) of a #rrggbb colour. */
export function luminance(hex: string): number {
  const c = hex.replace('#', '');
  const ch = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

export const isDark = (t: AppTheme) => luminance(t.bg) < 0.4;

/** WCAG contrast ratio between two colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Applies a theme to the whole window (CSS variables) and tells the host to match the title bar. */
export function applyAppTheme(t: AppTheme, root: HTMLElement = document.documentElement): void {
  const dark = isDark(t);
  const set = (k: string, v: string) => root.style.setProperty(k, v);
  set('--bg', t.bg);
  set('--bg-1', t.bg1);
  set('--bg-2', t.bg2);
  set('--bg-3', t.bg3);
  set('--line', t.line);
  set('--text', t.text);
  set('--muted', t.muted);
  set('--accent', t.accent);
  // A deeper accent for filled buttons, so white text on them stays readable.
  set('--accent-2', `color-mix(in srgb, ${t.accent} ${dark ? 78 : 88}%, #000)`);
  set('--danger', dark ? '#e06c75' : '#c4314b');
  set('--warn', dark ? '#e5c07b' : '#a86b00');
  set('--ok', dark ? '#98c379' : '#2e8b57');
  root.style.colorScheme = dark ? 'dark' : 'light';
  root.dataset.theme = dark ? 'dark' : 'light';
}

// ANSI colours used when the terminal follows the app theme.
const DARK_ANSI = {
  black: '#1b1e26', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d8dee9',
  brightBlack: '#5c6370', brightRed: '#ff7a85', brightGreen: '#b5e890', brightYellow: '#ffd68a', brightBlue: '#82c4ff', brightMagenta: '#dd99f0', brightCyan: '#7fd8e3', brightWhite: '#ffffff',
};
const LIGHT_ANSI = {
  black: '#1f2430', red: '#c4314b', green: '#22863a', yellow: '#9a6700', blue: '#1f5fbf', magenta: '#8e3fb0', cyan: '#0b7f84', white: '#57606a',
  brightBlack: '#6e7781', brightRed: '#d73a49', brightGreen: '#2c974b', brightYellow: '#b08000', brightBlue: '#2f74d0', brightMagenta: '#a952c8', brightCyan: '#1192a0', brightWhite: '#8c959f',
};

/** Terminal colours that match an app theme. */
export function terminalThemeFor(t: AppTheme): ITheme {
  const dark = isDark(t);
  return {
    ...(dark ? DARK_ANSI : LIGHT_ANSI),
    background: t.bg,
    foreground: t.text,
    cursor: t.accent,
    cursorAccent: t.bg,
    selectionBackground: dark ? '#2e3d55' : '#b6d4fe',
  };
}

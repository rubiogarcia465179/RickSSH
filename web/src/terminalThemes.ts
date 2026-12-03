// Terminal themes. Each one is three colours: background, text, and the user/prompt colour
// (what shells print `user@host` in, i.e. ANSI green). The other ANSI colours are derived so
// `ls`, `git` and error messages stay readable on that background.
import type { ITheme } from '@xterm/xterm';
import { isDark, luminance } from './appThemes';

export interface TermTheme {
  name: string;
  bg: string;
  fg: string;
  /** User/prompt colour: replaces ANSI green (and bright green), also used for the cursor. */
  prompt: string;
}

export const DEFAULT_TERMINAL_THEME = 'Classic';

export const TERMINAL_THEMES: TermTheme[] = [
  { name: 'Classic', bg: '#0c0c0c', fg: '#f2f2f2', prompt: '#4ade80' },
  { name: 'Midnight', bg: '#0f1115', fg: '#d8dee9', prompt: '#98c379' },
  { name: 'Ocean', bg: '#0b1622', fg: '#d6e4f0', prompt: '#4fc3f7' },
  { name: 'Amber', bg: '#140e05', fg: '#ffd9a0', prompt: '#ffb000' },
  { name: 'Violet', bg: '#1b1726', fg: '#ece6ff', prompt: '#c4a7ff' },
  { name: 'Solarized', bg: '#002b36', fg: '#e3dfcc', prompt: '#a3bd00' },
  { name: 'Gruvbox', bg: '#282828', fg: '#ebdbb2', prompt: '#b8bb26' },
  { name: 'Paper', bg: '#fbfbf8', fg: '#1f2430', prompt: '#1a7f37' },
];

/** Names used before terminal themes existed, mapped to the closest new one. */
export const LEGACY_TERMINAL_THEMES: Record<string, string> = {
  'Classic Black': 'Classic',
  'Solarized Dark': 'Solarized',
  'Solarized Light': 'Paper',
  'Gruvbox Dark': 'Gruvbox',
};

export function findTermTheme(name: string, custom: TermTheme[]): TermTheme | null {
  return custom.find((t) => t.name === name) ?? TERMINAL_THEMES.find((t) => t.name === name) ?? null;
}

const DARK = {
  black: '#3a3f4b', red: '#ff6b6b', yellow: '#f5d76e', blue: '#6cb6ff', magenta: '#d79bff', cyan: '#5fd7e0', white: '#d0d4dc',
  brightBlack: '#7a8290', brightRed: '#ff8f8f', brightYellow: '#ffe58f', brightBlue: '#8fcaff', brightMagenta: '#e5b8ff', brightCyan: '#85e6ee', brightWhite: '#ffffff',
};
const LIGHT = {
  black: '#1f2430', red: '#c4314b', yellow: '#9a6700', blue: '#1f5fbf', magenta: '#8e3fb0', cyan: '#0b7f84', white: '#57606a',
  brightBlack: '#6e7781', brightRed: '#d73a49', brightYellow: '#b08000', brightBlue: '#2f74d0', brightMagenta: '#a952c8', brightCyan: '#1192a0', brightWhite: '#8c959f',
};

/** Lighter (dark themes) or darker (light themes) version of a colour, for "bright" ANSI. */
function shade(hex: string, towardsWhite: boolean): string {
  const c = hex.replace('#', '');
  const ch = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
  const out = ch.map((v) => Math.round(towardsWhite ? v + (255 - v) * 0.25 : v * 0.8));
  return '#' + out.map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function xtermTheme(t: TermTheme): ITheme {
  const dark = luminance(t.bg) < 0.4;
  return {
    ...(dark ? DARK : LIGHT),
    background: t.bg,
    foreground: t.fg,
    green: t.prompt,
    brightGreen: shade(t.prompt, dark),
    cursor: t.prompt,
    cursorAccent: t.bg,
    selectionBackground: dark ? '#3a4a66' : '#b6d4fe',
  };
}

export { isDark };

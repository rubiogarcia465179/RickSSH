import type { ITheme } from '@xterm/xterm';
import { findAppTheme, terminalThemeFor, type AppTheme } from './appThemes';
import { DEFAULT_SHORTCUTS, type ActionId } from './shortcuts';

/** Terminal colour scheme that follows the app theme. */
export const FOLLOW_APP = 'Match app theme';

export interface Settings {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  /** Terminal colour scheme: FOLLOW_APP or one of THEMES. */
  theme: string;
  /** App theme (window colours): a built-in or a custom theme name. */
  appTheme: string;
  customThemes: AppTheme[];
  /** Session list order: A–Z, or your own order (drag and drop). */
  sidebarSort: 'alpha' | 'manual';
  background: string;
  foreground: string;
  cursorStyle: 'block' | 'bar' | 'underline';
  cursorBlink: boolean;
  scrollback: number;
  copyOnSelect: boolean;
  /** Ctrl+C copies when text is selected (otherwise it is ^C); Ctrl+V pastes. */
  smartCopyPaste: boolean;
  rightClick: 'menu' | 'paste';
  renderer: 'webgl' | 'dom';
  viewMode: 'tabs' | 'split';
  /** Split view: group panes by server IP, or arrange them freely. */
  splitLayout: 'ip' | 'free';
  /** Optional path to the VS Code executable when it is not found automatically. */
  codePath: string;
  /** Selected session tab id; null = "All". */
  activeSpace: string | null;
  /** Open the file browser automatically when a connection is active. */
  autoOpenFiles: boolean;
  restoreSessions: boolean;
  /** 2: files panel on Ctrl+B, and sessions not reopened at startup unless turned on again. */
  version: number;
  openProfiles: string[];
  sidebarWidth: number;
  sftpWidth: number;
  shortcuts: Record<ActionId, string>;
}

export const DEFAULT_SETTINGS: Settings = {
  fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
  fontSize: 14,
  lineHeight: 1.1,
  theme: FOLLOW_APP,
  appTheme: 'Midnight',
  customThemes: [],
  sidebarSort: 'alpha',
  background: '',
  foreground: '',
  cursorStyle: 'block',
  cursorBlink: true,
  scrollback: 20000,
  copyOnSelect: false,
  smartCopyPaste: true,
  rightClick: 'menu',
  renderer: 'webgl',
  viewMode: 'tabs',
  splitLayout: 'ip',
  codePath: '',
  activeSpace: null,
  autoOpenFiles: true,
  restoreSessions: false, // Like MobaXterm: only connect, and ask for passwords, when a session is opened
  version: 3,
  openProfiles: [],
  sidebarWidth: 260,
  sftpWidth: 380,
  shortcuts: { ...DEFAULT_SHORTCUTS },
};

export function parseSettings(json: string | null): Settings {
  if (!json) return structuredClone(DEFAULT_SETTINGS);
  try {
    const raw = JSON.parse(json) as Partial<Settings>;
    const settings = { ...structuredClone(DEFAULT_SETTINGS), ...raw, shortcuts: { ...DEFAULT_SHORTCUTS, ...(raw.shortcuts ?? {}) } };
    if ((raw.version ?? 1) < 2) {
      // The files panel moved to Ctrl+B. A shortcut the user chose is kept.
      if (raw.shortcuts?.toggleSftp === 'Ctrl+Shift+S') settings.shortcuts.toggleSftp = 'Ctrl+B';
      // Reconnecting at startup asked for passwords before any session was opened.
      settings.restoreSessions = false;
      settings.version = 2;
    }
    if ((raw.version ?? 1) < 3) {
      // App themes arrived; the old default terminal scheme now simply follows the app theme.
      if (!raw.theme || raw.theme === 'Midnight') settings.theme = FOLLOW_APP;
      settings.version = 3;
    }
    return settings;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

// Color schemes. All terminal colors are the public palettes of these schemes.
export const THEMES: Record<string, ITheme> = {
  Midnight: {
    background: '#0f1115', foreground: '#d8dee9', cursor: '#40c4a0', cursorAccent: '#0f1115', selectionBackground: '#2e3d55',
    black: '#1b1e26', red: '#e06c75', green: '#98c379', yellow: '#e5c07b', blue: '#61afef', magenta: '#c678dd', cyan: '#56b6c2', white: '#d8dee9',
    brightBlack: '#5c6370', brightRed: '#ff7a85', brightGreen: '#b5e890', brightYellow: '#ffd68a', brightBlue: '#82c4ff', brightMagenta: '#dd99f0', brightCyan: '#7fd8e3', brightWhite: '#ffffff',
  },
  'Solarized Dark': {
    background: '#002b36', foreground: '#839496', cursor: '#93a1a1', selectionBackground: '#073642',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#586e75', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
  },
  'Solarized Light': {
    background: '#fdf6e3', foreground: '#657b83', cursor: '#586e75', selectionBackground: '#eee8d5',
    black: '#073642', red: '#dc322f', green: '#859900', yellow: '#b58900', blue: '#268bd2', magenta: '#d33682', cyan: '#2aa198', white: '#eee8d5',
    brightBlack: '#002b36', brightRed: '#cb4b16', brightGreen: '#586e75', brightYellow: '#657b83', brightBlue: '#839496', brightMagenta: '#6c71c4', brightCyan: '#93a1a1', brightWhite: '#fdf6e3',
  },
  'Gruvbox Dark': {
    background: '#282828', foreground: '#ebdbb2', cursor: '#ebdbb2', selectionBackground: '#504945',
    black: '#282828', red: '#cc241d', green: '#98971a', yellow: '#d79921', blue: '#458588', magenta: '#b16286', cyan: '#689d6a', white: '#a89984',
    brightBlack: '#928374', brightRed: '#fb4934', brightGreen: '#b8bb26', brightYellow: '#fabd2f', brightBlue: '#83a598', brightMagenta: '#d3869b', brightCyan: '#8ec07c', brightWhite: '#ebdbb2',
  },
  'Classic Black': {
    background: '#000000', foreground: '#c0c0c0', cursor: '#ffffff', selectionBackground: '#404040',
    black: '#000000', red: '#c00000', green: '#00c000', yellow: '#c0c000', blue: '#0000c0', magenta: '#c000c0', cyan: '#00c0c0', white: '#c0c0c0',
    brightBlack: '#808080', brightRed: '#ff0000', brightGreen: '#00ff00', brightYellow: '#ffff00', brightBlue: '#5c5cff', brightMagenta: '#ff00ff', brightCyan: '#00ffff', brightWhite: '#ffffff',
  },
};

export function themeFor(s: Settings): ITheme {
  const base = s.theme === FOLLOW_APP || !THEMES[s.theme] ? terminalThemeFor(findAppTheme(s.appTheme, s.customThemes)) : THEMES[s.theme];
  return {
    ...base,
    background: s.background || base.background,
    foreground: s.foreground || base.foreground,
  };
}

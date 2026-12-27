import type { ITheme } from '@xterm/xterm';
import { findAppTheme, terminalThemeFor, type AppTheme } from './appThemes';
import { DEFAULT_TERMINAL_THEME, findTermTheme, LEGACY_TERMINAL_THEMES, xtermTheme, type TermTheme } from './terminalThemes';
import type { EchoMode } from './localEcho';
import { DEFAULT_SHORTCUTS, type ActionId } from './shortcuts';

/** Terminal colour scheme that follows the app theme. */
export const FOLLOW_APP = 'Match app theme';

/** A command kept for later; run = press Enter after typing it. */
export interface SavedCommand {
  id: string;
  name: string;
  command: string;
  run: boolean;
}

export interface Settings {
  fontFamily: string;
  fontSize: number;
  lineHeight: number;
  /** Terminal theme: a built-in or custom terminal theme name, or FOLLOW_APP. */
  theme: string;
  customTerminalThemes: TermTheme[];
  /** App theme (window colours): a built-in or a custom theme name. */
  appTheme: string;
  customThemes: AppTheme[];
  /** Colour a colourless server prompt (e.g. macOS zsh) so user@host stands out from output. */
  colorPrompt: boolean;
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
  /** 'split': terminals side by side, arranged like windows with Snap; 'tabs': one at a time. */
  viewMode: 'tabs' | 'split';
  /** Optional path to the VS Code executable when it is not found automatically. */
  codePath: string;
  /** Selected session tab id; null = "All". */
  activeSpace: string | null;
  /** Open the file browser automatically when a connection is active. */
  autoOpenFiles: boolean;
  /** Show dot files (.cache, .config...) in the file explorer. */
  showHidden: boolean;
  /** Files panel order: by name, size or date (folders always first), and whether reversed. */
  fileSort: 'name' | 'size' | 'date';
  fileSortDesc: boolean;
  /** Colour ERROR (red) and WARN (yellow) words in terminal output. */
  highlightKeywords: boolean;
  /** The server's CPU, memory and disk in the status bar (Linux servers). */
  serverStats: boolean;
  /** Show typed letters before the server echoes them: on slow connections, always, or never. */
  localEcho: EchoMode;
  /** Ask before pasting several lines where they would run at once. */
  pasteWarning: boolean;
  /** Tell when a terminal needs you (bell, a program's notification, a long command) while RickSSH is in the background. */
  notifications: boolean;
  /** Keep only the last lines of terminals that have been off screen for a while (less memory). */
  trimHidden: boolean;
  /** Show pictures that programs draw (Sixel and iTerm2 formats). */
  inlineImages: boolean;
  savedCommands: SavedCommand[];
  restoreSessions: boolean;
  /** 2: files panel on Ctrl+B, and sessions not reopened at startup unless turned on again. */
  version: number;
  openProfiles: string[];
  sidebarWidth: number;
  /** The left column (Sessions / Files) is hidden: Ctrl+B, like VS Code's side bar. */
  leftHidden: boolean;
  shortcuts: Record<ActionId, string>;
}

export const DEFAULT_SETTINGS: Settings = {
  fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Courier New', monospace",
  fontSize: 14,
  lineHeight: 1.1,
  theme: DEFAULT_TERMINAL_THEME,
  customTerminalThemes: [],
  appTheme: 'Midnight',
  customThemes: [],
  sidebarSort: 'alpha',
  colorPrompt: true,
  background: '',
  foreground: '',
  cursorStyle: 'block',
  cursorBlink: true,
  scrollback: 10000,
  copyOnSelect: false,
  smartCopyPaste: true,
  rightClick: 'menu',
  renderer: 'webgl',
  viewMode: 'split',
  codePath: '',
  activeSpace: null,
  autoOpenFiles: true,
  showHidden: false,
  fileSort: 'name',
  fileSortDesc: false,
  highlightKeywords: true,
  serverStats: true,
  localEcho: 'auto',
  pasteWarning: true,
  notifications: true,
  trimHidden: false,
  inlineImages: true,
  savedCommands: [],
  restoreSessions: false, // Like MobaXterm: only connect, and ask for passwords, when a session is opened
  version: 7,
  openProfiles: [],
  sidebarWidth: 260,
  leftHidden: false,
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
    if ((raw.version ?? 1) < 4) {
      // Terminal themes (background, text, prompt colour) arrived, with "Classic" as the default.
      // Old background/text overrides become a custom terminal theme so nothing is lost.
      const old = settings.theme;
      settings.theme = old === FOLLOW_APP || old === 'Midnight' && (raw.version ?? 1) < 3 ? DEFAULT_TERMINAL_THEME : LEGACY_TERMINAL_THEMES[old] ?? (findTermTheme(old, []) ? old : DEFAULT_TERMINAL_THEME);
      if (raw.background || raw.foreground) {
        const base = findTermTheme(settings.theme, [])!;
        settings.customTerminalThemes = [{ name: 'My colours', bg: raw.background || base.bg, fg: raw.foreground || base.fg, prompt: base.prompt }];
        settings.theme = 'My colours';
      }
      settings.background = '';
      settings.foreground = '';
      settings.version = 4;
    }
    if ((raw.version ?? 1) < 5) {
      // Terminals now arrange themselves side by side (grouped by server, Snap style) by default.
      settings.viewMode = 'split';
      settings.version = 5;
    }
    if ((raw.version ?? 1) < 6) {
      // Lighter: the default history went from 20 000 to 10 000 lines (half the memory). A value
      // the user chose is kept.
      if (raw.scrollback === 20000) settings.scrollback = 10000;
      settings.version = 6;
    }
    if ((raw.version ?? 1) < 7) {
      // Ctrl+B now hides the whole left column (VS Code); Files ⇄ Sessions moved to Ctrl+Shift+B.
      if (settings.shortcuts.toggleSftp === 'Ctrl+B') settings.shortcuts.toggleSftp = 'Ctrl+Shift+B';
      settings.version = 7;
    }
    return settings;
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

/** xterm.js colours for the chosen terminal theme (or the app theme, if the terminal follows it). */
export function themeFor(s: Settings): ITheme {
  if (s.theme === FOLLOW_APP) return terminalThemeFor(findAppTheme(s.appTheme, s.customThemes));
  return xtermTheme(findTermTheme(s.theme, s.customTerminalThemes) ?? findTermTheme(DEFAULT_TERMINAL_THEME, [])!);
}

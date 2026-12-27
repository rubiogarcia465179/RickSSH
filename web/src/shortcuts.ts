// Configurable keyboard shortcuts. Combos are normalized strings such as "Ctrl+Shift+C".

export type ActionId =
  | 'newSession'
  | 'copy'
  | 'paste'
  | 'find'
  | 'toggleSplit'
  | 'toggleLeft'
  | 'toggleSftp'
  | 'toggleMultiExec'
  | 'closeTab'
  | 'duplicateTab'
  | 'renameTab'
  | 'nextTab'
  | 'prevTab'
  | 'nextPane'
  | 'prevPane'
  | 'maximizePane'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'savedCommands'
  | 'tunnels'
  | 'settings'
  | 'focusSessions'
  | 'nextSpace'
  | 'prevSpace'
  | 'quickOpen'
  | 'openVsCode'
  | 'toggleFreeLayout';

export const ACTION_LABELS: Record<ActionId, string> = {
  newSession: 'New session',
  copy: 'Copy selection',
  paste: 'Paste (text or files)',
  find: 'Find in terminal',
  toggleSplit: 'Side by side / one at a time',
  toggleLeft: 'Hide / show the left column (terminals get the room)',
  toggleSftp: 'Files ⇄ Sessions in the left column',
  toggleMultiExec: 'Toggle multi-execution',
  closeTab: 'Close tab',
  duplicateTab: 'Duplicate tab',
  renameTab: 'Rename tab',
  nextTab: 'Next tab',
  prevTab: 'Previous tab',
  nextPane: 'Next pane',
  prevPane: 'Previous pane',
  maximizePane: 'Maximize / side by side',
  zoomIn: 'Font bigger',
  zoomOut: 'Font smaller',
  zoomReset: 'Font reset',
  savedCommands: 'Saved commands',
  tunnels: 'Tunnels of this connection',
  settings: 'Settings',
  focusSessions: 'Search sessions',
  nextSpace: 'Next session tab (Work, Home, ...)',
  prevSpace: 'Previous session tab',
  quickOpen: 'Quick open a session (new pane)',
  openVsCode: 'Open current folder in VS Code',
  toggleFreeLayout: 'Arrange terminals by server',
};

export const DEFAULT_SHORTCUTS: Record<ActionId, string> = {
  newSession: 'Ctrl+Shift+N',
  copy: 'Ctrl+Shift+C',
  paste: 'Ctrl+Shift+V',
  find: 'Ctrl+Shift+F',
  toggleSplit: 'Ctrl+Shift+D',
  toggleLeft: 'Ctrl+B', // Like the side bar in VS Code. Ctrl+B then no longer reaches the terminal (tmux, readline)
  toggleSftp: 'Ctrl+Shift+B',
  toggleMultiExec: 'Ctrl+Shift+M',
  closeTab: 'Ctrl+Shift+W',
  duplicateTab: 'Ctrl+Shift+T',
  renameTab: 'F2',
  nextTab: 'Ctrl+Tab',
  prevTab: 'Ctrl+Shift+Tab',
  nextPane: 'Alt+Shift+ArrowRight',
  prevPane: 'Alt+Shift+ArrowLeft',
  maximizePane: 'Ctrl+Shift+Enter',
  zoomIn: 'Ctrl+=',
  zoomOut: 'Ctrl+-',
  zoomReset: 'Ctrl+0',
  savedCommands: 'Ctrl+Shift+S',
  tunnels: 'Ctrl+Shift+U',
  settings: 'Ctrl+,',
  focusSessions: 'Ctrl+Shift+K',
  nextSpace: 'Ctrl+Shift+PageDown',
  prevSpace: 'Ctrl+Shift+PageUp',
  quickOpen: 'Ctrl+Shift+P',
  openVsCode: 'Ctrl+Shift+E',
  toggleFreeLayout: 'Ctrl+Shift+L',
};

interface KeyLike {
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

/** "Ctrl+Shift+C" for a keydown event, or null for a lone modifier. */
export function comboFromEvent(e: KeyLike): string | null {
  if (MODIFIER_KEYS.has(e.key)) return null;
  let key = e.key;
  if (key === ' ') key = 'Space';
  else if (key === '+') key = '=';
  else if (key === '_') key = '-';
  else if (key.length === 1) key = key.toUpperCase();
  const parts: string[] = [];
  if (e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  if (e.metaKey) parts.push('Meta');
  parts.push(key);
  return parts.join('+');
}

/** Normalizes a user-typed combo ("shift+ctrl+c" -> "Ctrl+Shift+C"). */
export function normalizeCombo(combo: string): string {
  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return comboFromEvent({
    key: key.length === 1 ? key : key,
    ctrlKey: mods.has('ctrl') || mods.has('control'),
    shiftKey: mods.has('shift'),
    altKey: mods.has('alt'),
    metaKey: mods.has('meta') || mods.has('win'),
  }) ?? '';
}

export function findAction(map: Record<ActionId, string>, combo: string): ActionId | null {
  for (const [action, c] of Object.entries(map) as [ActionId, string][]) {
    if (c && c === combo) return action;
  }
  return null;
}

/** Actions bound to the same combo (shown as a warning in the settings dialog). */
export function conflicts(map: Record<ActionId, string>): string[] {
  const seen = new Map<string, ActionId>();
  const out: string[] = [];
  for (const [action, c] of Object.entries(map) as [ActionId, string][]) {
    if (!c) continue;
    const other = seen.get(c);
    if (other) out.push(`${c}: ${ACTION_LABELS[other]} / ${ACTION_LABELS[action]}`);
    else seen.set(c, action);
  }
  return out;
}

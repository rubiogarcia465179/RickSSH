import { describe, expect, it } from 'vitest';
import { parseSettings } from './settings';

describe('settings from older versions', () => {
  it('moves the files panel to Ctrl+B and stops reopening sessions at startup', () => {
    const s = parseSettings(JSON.stringify({ restoreSessions: true, shortcuts: { toggleSftp: 'Ctrl+Shift+S' } }));
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+B');
    expect(s.restoreSessions).toBe(false);
    expect(s.version).toBe(3);
  });

  it('keeps a shortcut the user chose', () => {
    expect(parseSettings(JSON.stringify({ shortcuts: { toggleSftp: 'Alt+F' } })).shortcuts.toggleSftp).toBe('Alt+F');
  });

  it('respects choices made after the update', () => {
    const s = parseSettings(JSON.stringify({ version: 2, restoreSessions: true, shortcuts: { toggleSftp: 'Ctrl+Shift+S' } }));
    expect(s.restoreSessions).toBe(true);
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+Shift+S');
  });

  it('new installs use Ctrl+B and connect only when asked', () => {
    const s = parseSettings(null);
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+B');
    expect(s.restoreSessions).toBe(false);
  });
});

describe('themes', () => {
  it('old default terminal scheme follows the app theme; a chosen scheme is kept', () => {
    expect(parseSettings(JSON.stringify({ version: 2, theme: 'Midnight' })).theme).toBe('Match app theme');
    expect(parseSettings(JSON.stringify({ version: 2, theme: 'Gruvbox Dark' })).theme).toBe('Gruvbox Dark');
    expect(parseSettings(null).appTheme).toBe('Midnight');
  });
});

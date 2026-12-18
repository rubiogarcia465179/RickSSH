import { describe, expect, it } from 'vitest';
import { parseSettings } from './settings';

describe('settings from older versions', () => {
  it('gives Ctrl+B to the left column and stops reopening sessions at startup', () => {
    const s = parseSettings(JSON.stringify({ restoreSessions: true, shortcuts: { toggleSftp: 'Ctrl+Shift+S' } }));
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+Shift+B');
    expect(s.shortcuts.toggleLeft).toBe('Ctrl+B');
    expect(s.restoreSessions).toBe(false);
    expect(s.version).toBe(7);
    expect(s.viewMode).toBe('split'); // side by side (Snap style) is the default now
  });

  it('keeps a shortcut the user chose', () => {
    expect(parseSettings(JSON.stringify({ shortcuts: { toggleSftp: 'Alt+F' } })).shortcuts.toggleSftp).toBe('Alt+F');
  });

  it('respects choices made after the update', () => {
    const s = parseSettings(JSON.stringify({ version: 2, restoreSessions: true, shortcuts: { toggleSftp: 'Ctrl+Shift+S' } }));
    expect(s.restoreSessions).toBe(true);
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+Shift+S');
  });

  it('Files ⇄ Sessions moves off Ctrl+B, which now hides the left column', () => {
    const s = parseSettings(JSON.stringify({ version: 6, shortcuts: { toggleSftp: 'Ctrl+B' } }));
    expect(s.shortcuts.toggleSftp).toBe('Ctrl+Shift+B');
    expect(s.shortcuts.toggleLeft).toBe('Ctrl+B');
  });

  it('new installs use Ctrl+B and connect only when asked', () => {
    const s = parseSettings(null);
    expect(s.shortcuts.toggleLeft).toBe('Ctrl+B');
    expect(s.restoreSessions).toBe(false);
  });
});

describe('terminal themes', () => {
  it('Classic is the default; older defaults move to it, a chosen scheme maps to its new name', () => {
    expect(parseSettings(null).theme).toBe('Classic');
    expect(parseSettings(JSON.stringify({ version: 2, theme: 'Midnight' })).theme).toBe('Classic');
    expect(parseSettings(JSON.stringify({ version: 3, theme: 'Match app theme' })).theme).toBe('Classic');
    expect(parseSettings(JSON.stringify({ version: 3, theme: 'Gruvbox Dark' })).theme).toBe('Gruvbox');
    expect(parseSettings(null).appTheme).toBe('Midnight');
  });

  it('old colour overrides become a custom terminal theme', () => {
    const s = parseSettings(JSON.stringify({ version: 3, theme: 'Classic Black', background: '#101010' }));
    expect(s.theme).toBe('My colours');
    expect(s.customTerminalThemes[0]).toMatchObject({ bg: '#101010', fg: '#f2f2f2', prompt: '#4ade80' });
    expect(s.background).toBe('');
  });

  it('halves the old default history (20 000 lines) but keeps a value the user chose', () => {
    expect(parseSettings(JSON.stringify({ version: 5, scrollback: 20000 })).scrollback).toBe(10000);
    expect(parseSettings(JSON.stringify({ version: 5, scrollback: 50000 })).scrollback).toBe(50000);
    expect(parseSettings(null).scrollback).toBe(10000);
  });
});

import { describe, expect, it } from 'vitest';
import { DEFAULT_SHORTCUTS, comboFromEvent, conflicts, findAction, normalizeCombo } from './shortcuts';

const ev = (key: string, mods: Partial<{ ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
  key,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  ...mods,
});

describe('shortcuts', () => {
  it('normalizes events with a fixed modifier order', () => {
    expect(comboFromEvent(ev('c', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+C');
    expect(comboFromEvent(ev('C', { shiftKey: true, ctrlKey: true }))).toBe('Ctrl+Shift+C');
    expect(comboFromEvent(ev('Tab', { ctrlKey: true }))).toBe('Ctrl+Tab');
    expect(comboFromEvent(ev('+', { ctrlKey: true, shiftKey: true }))).toBe('Ctrl+Shift+=');
    expect(comboFromEvent(ev('Shift', { shiftKey: true }))).toBeNull();
  });

  it('normalizes typed combos', () => {
    expect(normalizeCombo('shift+ctrl+c')).toBe('Ctrl+Shift+C');
    expect(normalizeCombo('F2')).toBe('F2');
  });

  it('finds the bound action', () => {
    expect(findAction(DEFAULT_SHORTCUTS, 'Ctrl+Shift+V')).toBe('paste');
    expect(findAction(DEFAULT_SHORTCUTS, 'Ctrl+Q')).toBeNull();
  });

  it('defaults have no conflicts, duplicates are reported', () => {
    expect(conflicts(DEFAULT_SHORTCUTS)).toEqual([]);
    expect(conflicts({ ...DEFAULT_SHORTCUTS, paste: 'Ctrl+Shift+C' })).toHaveLength(1);
  });
});

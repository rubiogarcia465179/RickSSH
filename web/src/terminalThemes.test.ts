import { describe, expect, it } from 'vitest';
import { contrast } from './appThemes';
import { TERMINAL_THEMES, xtermTheme } from './terminalThemes';

describe('terminal themes', () => {
  it('offers several themes, default Classic = white on black with a green prompt', () => {
    expect(TERMINAL_THEMES.length).toBeGreaterThanOrEqual(6);
    const c = TERMINAL_THEMES[0];
    expect(c.name).toBe('Classic');
    expect(contrast(c.fg, c.bg)).toBeGreaterThan(15);
  });

  it('every theme is readable: text and prompt colour against its background', () => {
    for (const t of TERMINAL_THEMES) {
      expect(contrast(t.fg, t.bg), `${t.name} text`).toBeGreaterThanOrEqual(7);
      expect(contrast(t.prompt, t.bg), `${t.name} prompt`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('the prompt colour is what shells print user@host in (ANSI green) and the cursor', () => {
    const x = xtermTheme({ name: 'x', bg: '#000000', fg: '#ffffff', prompt: '#ff00aa' });
    expect(x.green).toBe('#ff00aa');
    expect(x.cursor).toBe('#ff00aa');
    expect(x.brightGreen).not.toBe('#ff00aa');
  });
});

import { describe, expect, it } from 'vitest';
import { APP_THEMES, contrast, findAppTheme, isDark, terminalThemeFor } from './appThemes';

describe('app themes', () => {
  it('ships at least five themes, with readable text and accents', () => {
    expect(APP_THEMES.length).toBeGreaterThanOrEqual(5);
    for (const t of APP_THEMES) {
      expect(contrast(t.text, t.bg), `${t.name} text`).toBeGreaterThanOrEqual(7);
      expect(contrast(t.muted, t.bg1), `${t.name} secondary text`).toBeGreaterThanOrEqual(3.5);
      expect(contrast(t.accent, t.bg), `${t.name} accent`).toBeGreaterThanOrEqual(3);
    }
  });

  it('finds custom themes first and falls back to the default', () => {
    const custom = [{ ...APP_THEMES[1], name: 'Mine' }];
    expect(findAppTheme('Mine', custom).name).toBe('Mine');
    expect(findAppTheme('Nope', custom).name).toBe('Midnight');
  });

  it('terminal follows light and dark themes', () => {
    const light = APP_THEMES.find((t) => !isDark(t))!;
    expect(terminalThemeFor(light).background).toBe(light.bg);
    expect(contrast(terminalThemeFor(light).foreground!, light.bg)).toBeGreaterThan(7);
  });
});

import { describe, expect, it } from 'vitest';
import { autoLayout, bestGrid, compareAddress, groupColor } from './layout';

describe('compareAddress', () => {
  it('sorts IPv4 numerically, then IPv6, then names', () => {
    const list = ['web.example', '10.0.0.10', 'fe80::1', '10.0.0.9', '2.1.1.1', 'api.example'];
    expect(list.sort(compareAddress)).toEqual(['2.1.1.1', '10.0.0.9', '10.0.0.10', 'fe80::1', 'api.example', 'web.example']);
  });
});

describe('bestGrid', () => {
  it('uses a single cell for one pane', () => {
    expect(bestGrid(1, 1600, 900, 1.9)).toEqual({ cols: 1, rows: 1 });
  });
  it('puts two panes side by side on a wide screen and stacked on a tall one', () => {
    expect(bestGrid(2, 1920, 1080, 1.9).cols).toBe(1);
    expect(bestGrid(2, 3440, 1000, 1.9)).toEqual({ cols: 2, rows: 1 });
    expect(bestGrid(2, 800, 1600, 1.9)).toEqual({ cols: 1, rows: 2 });
  });
  it('never leaves a whole empty row', () => {
    for (let n = 1; n <= 12; n++) {
      const g = bestGrid(n, 1600, 900, 1.9);
      expect(g.cols * g.rows).toBeGreaterThanOrEqual(n);
      expect((g.rows - 1) * g.cols).toBeLessThan(n);
    }
  });
});

describe('autoLayout', () => {
  it('groups panes by IP and orders groups by address', () => {
    const l = autoLayout([
      { id: 'a', group: '10.0.0.20' },
      { id: 'b', group: '10.0.0.3' },
      { id: 'c', group: '10.0.0.20' },
    ]);
    const groups = l.rows.flat();
    expect(groups.map((g) => g.key)).toEqual(['10.0.0.3', '10.0.0.20']);
    expect(groups[1].rows.flat()).toEqual(['a', 'c']);
  });

  it('adding a window only changes its own group', () => {
    const base = [
      { id: 'a', group: '10.0.0.1' },
      { id: 'b', group: '10.0.0.2' },
    ];
    const before = autoLayout(base).rows.flat();
    const after = autoLayout([...base, { id: 'c', group: '10.0.0.2' }]).rows.flat();
    expect(after[0]).toEqual(before[0]);
    expect(after[1].rows.flat()).toEqual(['b', 'c']);
  });

  it('keeps every pane exactly once', () => {
    const panes = Array.from({ length: 23 }, (_, i) => ({ id: 'p' + i, group: '192.168.1.' + (i % 5) }));
    const ids = autoLayout(panes).rows.flat().flatMap((g) => g.rows.flat());
    expect(ids.sort()).toEqual(panes.map((p) => p.id).sort());
  });

  it('signature changes only when the arrangement changes', () => {
    const p = [{ id: 'a', group: 'h' }];
    expect(autoLayout(p).signature).toBe(autoLayout(p).signature);
    expect(autoLayout([...p, { id: 'b', group: 'h' }]).signature).not.toBe(autoLayout(p).signature);
  });
});

describe('manual arrangement', () => {
  it('honours a dragged group order, then sorts the rest by address', () => {
    const panes = [{ id: 'a', group: '10.0.0.1' }, { id: 'b', group: '10.0.0.2' }, { id: 'c', group: '10.0.0.3' }];
    const keys = autoLayout(panes, 1600, 900, { groupOrder: ['10.0.0.3'] }).rows.flat().map((g) => g.key);
    expect(keys).toEqual(['10.0.0.3', '10.0.0.1', '10.0.0.2']);
  });

  it('free layout puts every pane in one grid in the given order', () => {
    const l = autoLayout([{ id: 'x', group: 'h2' }, { id: 'y', group: 'h1' }, { id: 'z', group: 'h2' }], 1600, 900, { free: true });
    expect(l.rows.flat()).toHaveLength(1);
    expect(l.rows.flat()[0].rows.flat()).toEqual(['x', 'y', 'z']);
  });
});

describe('groupColor', () => {
  it('is stable per key', () => {
    expect(groupColor('10.0.0.1')).toBe(groupColor('10.0.0.1'));
    expect(groupColor('10.0.0.1')).not.toBe(groupColor('10.0.0.2'));
  });
});

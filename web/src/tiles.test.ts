import { describe, expect, it } from 'vitest';
import { balance, even, fromGroups, insertNear, removeBalanced, isEmptySlot, leaf, leafRect, leaves, prune, removeLeaf, signature, snap, tileViews, zoneAt, zoneRect } from './tiles';

describe('snap', () => {
  it('edges put the dragged terminal side by side with the target', () => {
    expect(signature(snap(null, 'a', 'b', 'right'))).toBe('row(a,b)');
    expect(signature(snap(null, 'a', 'b', 'left'))).toBe('row(b,a)');
    expect(signature(snap(null, 'a', 'b', 'top'))).toBe('col(b,a)');
    expect(signature(snap(null, 'a', 'b', 'bottom'))).toBe('col(a,b)');
  });

  it('a corner gives a quarter and leaves an empty slot to fill', () => {
    const t = snap(null, 'a', 'b', 'tr');
    expect(tileViews(t)).toEqual(['a', 'b']);
    expect(leaves(t).filter(isEmptySlot)).toHaveLength(1);
    expect(signature(t)).toMatch(/^row\(a,col\(b,~\d+\)\)$/);
    const slot = leaves(t).find(isEmptySlot)!;
    expect(signature(snap(t, slot, 'c', 'center'))).toBe('row(a,col(b,c))');
  });

  it('moving a terminal that is already placed takes it out of its old spot', () => {
    const t = snap(snap(null, 'a', 'b', 'right'), 'b', 'c', 'bottom'); // row(a,col(b,c))
    expect(signature(snap(t, 'a', 'c', 'left'))).toBe('row(row(c,a),b)');
  });

  it('the middle replaces the target; dropping on itself changes nothing', () => {
    expect(signature(snap(snap(null, 'a', 'b', 'right'), 'a', 'c', 'center'))).toBe('row(c,b)');
    expect(signature(snap(leaf('a'), 'a', 'a', 'left'))).toBe('a');
  });
});

describe('removeLeaf / prune', () => {
  it('the sibling takes the freed space', () => {
    const t = snap(snap(null, 'a', 'b', 'right'), 'b', 'c', 'bottom');
    expect(signature(removeLeaf(t, 'b'))).toBe('row(a,c)');
  });
  it('a layout with a single terminal is no layout', () => {
    expect(prune(snap(null, 'a', 'b', 'right'), (k) => k === 'a')).toBeNull();
    expect(signature(prune(snap(null, 'a', 'b', 'right'), () => true))).toBe('row(a,b)');
  });
});

describe('zones', () => {
  it('corners, edges and the middle', () => {
    expect(zoneAt(0.05, 0.05)).toBe('tl');
    expect(zoneAt(0.95, 0.95)).toBe('br');
    expect(zoneAt(0.95, 0.5)).toBe('right');
    expect(zoneAt(0.5, 0.1)).toBe('top');
    expect(zoneAt(0.5, 0.5)).toBe('center');
  });
  it('preview rectangles', () => {
    expect(zoneRect('right')).toEqual({ x: 0.5, y: 0, w: 0.5, h: 1 });
    expect(zoneRect('bl')).toEqual({ x: 0, y: 0.5, w: 0.5, h: 0.5 });
    expect(zoneRect('center')).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });
});


describe('automatic arrangement', () => {
  it('equal parts', () => {
    const t = even('row', [leaf('a'), leaf('b'), leaf('c')]);
    expect(signature(t)).toBe('row(a,row(b,c))');
    expect(leafRect(t, 'a')!.w).toBeCloseTo(1 / 3);
    expect(leafRect(t, 'c')!.w).toBeCloseTo(1 / 3);
  });
  it('server groups become a snap layout', () => {
    const t = fromGroups([[{ rows: [['a', 'b']] }, { rows: [['c'], ['d']] }]]);
    expect(signature(t)).toBe('row(row(a,b),col(c,d))');
  });
  it('a new terminal opens beside its sibling, along the longer side', () => {
    expect(signature(insertNear(leaf('a'), 'b', 'a'))).toBe('row(a,b)'); // wide space: side by side
    const tall = insertNear(insertNear(leaf('a'), 'b', 'a'), 'c', 'b', 800, 900); // b is 400x900
    expect(signature(tall)).toBe('row(a,col(b,c))');
    expect(signature(insertNear(null, 'a', null))).toBe('a');
  });
  it('with no sibling, the largest space is split', () => {
    const t = { t: 'split', dir: 'row', a: leaf('a'), b: leaf('b'), ratio: 0.7 } as const;
    expect(signature(insertNear(t, 'c', null))).toBe('row(row(a,c),b)');
  });
  it('never squeezes a terminal: a space too small to halve is skipped', () => {
    // a is 400 px wide: halving it would give 200 px; the new terminal goes to the larger b instead.
    const t = { t: 'split', dir: 'row', a: leaf('a'), b: leaf('b'), ratio: 0.25 } as const;
    expect(signature(insertNear(t, 'c', [['a']], 1600, 300))).toBe('row(a,row(b,c))');
    // Tiers: the terminal it was opened from first, then the same server's.
    expect(signature(insertNear(t, 'c', [['a'], ['b']], 1600, 900))).toBe('row(col(a,c),b)');
  });
  it('an explicit neighbour wins, even when small', () => {
    const t = { t: 'split', dir: 'row', a: leaf('a'), b: leaf('b'), ratio: 0.25 } as const;
    expect(signature(insertNear(t, 'c', 'a', 1600, 300, undefined, true))).toBe('row(row(a,c),b)');
  });
  it('rows are as tall as what they hold: no tiny panes next to empty space', () => {
    // Two stacked terminals in the first row, one in the second: the first row gets 2/3.
    const t = fromGroups([[{ rows: [['a'], ['b']] }, { rows: [['c']] }], [{ rows: [['d']] }]])!;
    expect(leafRect(t, 'a')!.h).toBeCloseTo(1 / 3);
    expect(leafRect(t, 'd')!.h).toBeCloseTo(1 / 3);
  });
  it('closing a terminal re-sizes only around the gap', () => {
    // row(a, col(b, c, d)) with a custom 0.3 for a; closing c gives b and d halves, a keeps 0.3.
    const t = { t: 'split', dir: 'row', ratio: 0.3, a: leaf('a'), b: even('col', [leaf('b'), leaf('c'), leaf('d')]) } as const;
    const r = removeBalanced(t, 'c')!;
    expect(signature(r)).toBe('row(a,col(b,d))');
    expect(leafRect(r, 'a')!.w).toBeCloseTo(0.3);
    expect(leafRect(r, 'b')!.h).toBeCloseTo(0.5);
    expect(balance(leaf('a'))).toEqual(leaf('a'));
  });
});

// Side-by-side terminals, arranged like Windows Snap. A layout is a tree: each split holds two
// parts side by side ('row') or stacked ('col'); each leaf is a terminal (its view key) or an
// empty slot that offers the other open terminals ("snap assist"). Pure functions only.

export type Tile =
  | { t: 'leaf'; key: string }
  | { t: 'split'; dir: 'row' | 'col'; a: Tile; b: Tile; ratio: number };

/** Where on a pane something is dropped: an edge (half), a corner (quarter) or the middle (replace). */
export type Zone = 'center' | 'left' | 'right' | 'top' | 'bottom' | 'tl' | 'tr' | 'bl' | 'br';

const EMPTY = '~';
let emptySeq = 0;

export const leaf = (key: string): Tile => ({ t: 'leaf', key });
export const isEmptySlot = (key: string) => key.startsWith(EMPTY);
const emptySlot = (): Tile => leaf(EMPTY + ++emptySeq);
const split = (dir: 'row' | 'col', a: Tile, b: Tile): Tile => ({ t: 'split', dir, a, b, ratio: 0.5 });

export function leaves(t: Tile | null): string[] {
  if (!t) return [];
  return t.t === 'leaf' ? [t.key] : [...leaves(t.a), ...leaves(t.b)];
}

/** Terminals in the layout (empty slots left out). */
export const tileViews = (t: Tile | null) => leaves(t).filter((k) => !isEmptySlot(k));

/** Takes a leaf out; its sibling takes the freed space. */
export function removeLeaf(t: Tile | null, key: string): Tile | null {
  if (!t) return null;
  if (t.t === 'leaf') return t.key === key ? null : t;
  const a = removeLeaf(t.a, key);
  const b = removeLeaf(t.b, key);
  if (!a) return b;
  if (!b) return a;
  return a === t.a && b === t.b ? t : { ...t, a, b };
}

export function replaceLeaf(t: Tile, key: string, by: Tile): Tile {
  if (t.t === 'leaf') return t.key === key ? by : t;
  const a = replaceLeaf(t.a, key, by);
  const b = replaceLeaf(t.b, key, by);
  return a === t.a && b === t.b ? t : { ...t, a, b };
}

/** Leaves whose terminal is gone are dropped; a layout of one terminal (or none) is no layout. */
export function prune(t: Tile | null, alive: (key: string) => boolean): Tile | null {
  for (const k of leaves(t)) if (!isEmptySlot(k) && !alive(k)) t = removeLeaf(t, k);
  return tileViews(t).length > 1 || (t && leaves(t).length > 1) ? t : null;
}

/**
 * Drops <paramref name="dragged"/> on the leaf <paramref name="target"/>:
 * - an edge splits the target in two halves, the dragged terminal on that side;
 * - a corner gives it that quarter; the target keeps the other half and the last quarter is an
 *   empty slot that offers the other open terminals (like Windows' snap assist);
 * - the middle puts it in the target's place.
 */
export function snap(t: Tile | null, target: string, dragged: string, zone: Zone): Tile {
  if (target === dragged) return t ?? leaf(target);
  let base = removeLeaf(t ?? leaf(target), dragged) ?? leaf(target);
  if (!leaves(base).includes(target)) base = leaf(target);
  const d = leaf(dragged), tg = leaf(target);
  const by: Record<Zone, () => Tile> = {
    center: () => d,
    left: () => split('row', d, tg),
    right: () => split('row', tg, d),
    top: () => split('col', d, tg),
    bottom: () => split('col', tg, d),
    tl: () => split('row', split('col', d, emptySlot()), tg),
    bl: () => split('row', split('col', emptySlot(), d), tg),
    tr: () => split('row', tg, split('col', d, emptySlot())),
    br: () => split('row', tg, split('col', emptySlot(), d)),
  };
  // Dropping on an empty slot simply fills it.
  return replaceLeaf(base, target, isEmptySlot(target) ? d : by[zone]());
}

/** The zone under the pointer, from its position inside the target (0..1 on each axis). */
export function zoneAt(fx: number, fy: number): Zone {
  const CORNER = 0.2, EDGE = 0.26;
  const left = fx < CORNER, right = fx > 1 - CORNER, top = fy < CORNER, bottom = fy > 1 - CORNER;
  if (top && left) return 'tl';
  if (top && right) return 'tr';
  if (bottom && left) return 'bl';
  if (bottom && right) return 'br';
  const d = { left: fx, right: 1 - fx, top: fy, bottom: 1 - fy };
  const [edge, dist] = Object.entries(d).sort((x, y) => x[1] - y[1])[0] as [Zone, number];
  return dist < EDGE ? edge : 'center';
}

/** The part of the target the dragged terminal will take, as fractions (for the preview). */
export function zoneRect(zone: Zone): { x: number; y: number; w: number; h: number } {
  const half = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5] } as Record<string, number[]>;
  const quarter = { tl: [0, 0], tr: [0.5, 0], bl: [0, 0.5], br: [0.5, 0.5] } as Record<string, number[]>;
  const r = half[zone] ?? (quarter[zone] ? [...quarter[zone], 0.5, 0.5] : [0, 0, 1, 1]);
  return { x: r[0], y: r[1], w: r[2], h: r[3] };
}

/** A stable text form, so the workspace is only rebuilt when the arrangement changes. */
export function signature(t: Tile | null): string {
  if (!t) return '';
  return t.t === 'leaf' ? t.key : `${t.dir}(${signature(t.a)},${signature(t.b)})`;
}

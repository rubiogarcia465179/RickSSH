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

/** Takes a leaf out and re-sizes the parts around the gap, so no terminal sits next to empty space. */
export function removeBalanced(t: Tile | null, key: string): Tile | null {
  const sibling = (n: Tile | null): Tile | null => {
    if (!n || n.t === 'leaf') return null;
    if (n.a.t === 'leaf' && n.a.key === key) return n.b;
    if (n.b.t === 'leaf' && n.b.key === key) return n.a;
    return sibling(n.a) ?? sibling(n.b);
  };
  const near = sibling(t);
  const out = removeLeaf(t, key);
  return t && out && near ? resized(t, out) : out;
}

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

/** Equal parts in one direction: a, b, c → split(a, split(b, c)) with ratios 1/3 and 1/2. */
export function even(dir: 'row' | 'col', parts: Tile[]): Tile {
  if (parts.length === 1) return parts[0];
  return { t: 'split', dir, a: parts[0], b: even(dir, parts.slice(1)), ratio: 1 / parts.length };
}

/**
 * The automatic arrangement as a snap layout: rows of server groups, each group a grid of its
 * terminals (from autoLayout). The user can move anything afterwards.
 */
export function fromGroups(rows: { rows: string[][] }[][]): Tile | null {
  if (rows.length === 0) return null;
  return balance(even('col', rows.map((row) => even('row', row.map((g) => even('col', g.rows.map((r) => even('row', r.map(leaf)))))))));
}

/** How many terminals a part holds across <paramref name="dir"/> (side by side for 'row'). */
function across(t: Tile, dir: 'row' | 'col'): number {
  if (t.t === 'leaf') return 1;
  return t.dir === dir ? across(t.a, dir) + across(t.b, dir) : Math.max(across(t.a, dir), across(t.b, dir));
}

/**
 * Sizes every split by what it holds, so each terminal gets a similar share: a row with two
 * stacked terminals is taller than a row with one.
 */
export function balance(t: Tile): Tile {
  if (t.t === 'leaf') return t;
  const a = balance(t.a), b = balance(t.b);
  const wa = across(a, t.dir), wb = across(b, t.dir);
  return { ...t, a, b, ratio: wa / (wa + wb) };
}

/**
 * After a terminal was added to or taken out of <paramref name="before"/>: the splits whose
 * contents changed in their direction are re-sized by what they hold now; every other split keeps
 * the size you gave it.
 */
function resized(before: Tile, after: Tile): Tile {
  if (before === after || before.t === 'leaf' || after.t === 'leaf' || before.dir !== after.dir) return after;
  const a = after.a === before.a ? after.a : resized(before.a, after.a);
  const b = after.b === before.b ? after.b : resized(before.b, after.b);
  const wa = across(a, after.dir), wb = across(b, after.dir);
  const same = wa === across(before.a, before.dir) && wb === across(before.b, before.dir);
  return { ...after, a, b, ratio: same ? after.ratio : wa / (wa + wb) };
}

/** Where a leaf sits, in the units of <paramref name="w"/> x <paramref name="h"/>. */
export function leafRect(t: Tile, key: string, w = 1, h = 1, x = 0, y = 0): { x: number; y: number; w: number; h: number } | null {
  if (t.t === 'leaf') return t.key === key ? { x, y, w, h } : null;
  if (t.dir === 'row') return leafRect(t.a, key, w * t.ratio, h, x, y) ?? leafRect(t.b, key, w * (1 - t.ratio), h, x + w * t.ratio, y);
  return leafRect(t.a, key, w, h * t.ratio, x, y) ?? leafRect(t.b, key, w, h * (1 - t.ratio), x, y + h * t.ratio);
}

/** The smallest half worth making, in pixels (about 45 columns, or 8 rows). */
export const MIN_PART = { w: 360, h: 160 };

/**
 * A new terminal joins the layout next to its siblings, like a new window that opens beside the
 * others. <paramref name="near"/> lists candidates in tiers (the terminal it was opened from,
 * then terminals on the same server); within the first tier that has room, the largest space is
 * split along its longer side. A space is only split when both halves stay usable; if no
 * candidate has room, the largest space on screen is split. With <paramref name="explicit"/>
 * (you asked for it next to that terminal) the first candidate is used whatever its size.
 */
export function insertNear(t: Tile | null, key: string, near: string | null | string[][], w = 1600, h = 900, min = MIN_PART, explicit = false): Tile {
  if (!t) return leaf(key);
  const all = leaves(t);
  const tiers = near === null ? [] : typeof near === 'string' ? [[near]] : near;
  const info = (k: string) => {
    const r = leafRect(t, k, w, h)!;
    // Character cells are about twice as tall as wide: split sideways unless the space is narrow.
    const dir: 'row' | 'col' = r.w / r.h >= 1.2 ? 'row' : 'col';
    return { k, r, dir, area: r.w * r.h, fits: dir === 'row' ? r.w / 2 >= min.w : r.h / 2 >= min.h };
  };
  const largest = (ks: string[]) => ks.map(info).sort((a, b) => b.area - a.area)[0];
  let pick: ReturnType<typeof info> | undefined;
  const asked = explicit ? tiers[0]?.find((k) => all.includes(k)) : undefined;
  if (asked) pick = info(asked);
  else for (const tier of tiers) {
    pick = largest(tier.filter((k) => all.includes(k)).filter((k) => info(k).fits));
    if (pick) break;
  }
  pick ??= largest(all);
  return resized(t, replaceLeaf(t, pick.k, split(pick.dir, leaf(pick.k), leaf(key))));
}

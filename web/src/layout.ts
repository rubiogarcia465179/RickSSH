// Split view auto-layout: panes are grouped by the IP they are connected to, groups are sorted
// by address, and both the grid of groups and the grid inside each group are sized for the
// viewport so terminals keep a comfortable shape. Pure functions: easy to test, and the
// workspace only re-parents existing terminal elements into the computed slots.

export interface PaneInfo {
  id: string;
  /** Usually the remote IP (or target host name behind a jump host). */
  group: string;
}

export interface GroupBox {
  key: string;
  /** Rows of pane ids; the last row may be shorter and stretches to fill. */
  rows: string[][];
}

export interface SplitLayout {
  /** Rows of groups; the last row may be shorter and stretches to fill. */
  rows: GroupBox[][];
  signature: string;
}

/** Character cells are ~2x taller than wide, so ~1.9:1 pixels gives a classic 80x24-ish pane. */
const IDEAL_ASPECT = 1.9;

export interface LayoutOptions {
  /** Groups the user dragged into a custom order; others follow, sorted by address. */
  groupOrder?: string[];
  /** Free layout: one grid, no grouping by IP, panes in the given order. */
  free?: boolean;
}

/** Panes must be passed in the user's order; it is kept inside each group. */
export function autoLayout(panes: PaneInfo[], width = 1600, height = 900, opts: LayoutOptions = {}): SplitLayout {
  const groups = new Map<string, string[]>();
  for (const p of panes) {
    const key = opts.free ? '' : p.group;
    const list = groups.get(key);
    if (list) list.push(p.id);
    else groups.set(key, [p.id]);
  }

  const order = opts.groupOrder ?? [];
  const rank = (k: string) => {
    const i = order.indexOf(k);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const keys = [...groups.keys()].sort((a, b) => rank(a) - rank(b) || compareAddress(a, b));
  const outer = bestGrid(keys.length, width, height, IDEAL_ASPECT * 1.2);
  const rows: GroupBox[][] = [];
  keys.forEach((key, i) => {
    const r = Math.floor(i / outer.cols);
    // Width of this group's cell (the last row may hold fewer groups, so they get wider).
    const inRow = Math.min(outer.cols, keys.length - r * outer.cols);
    const cellW = width / inRow;
    const cellH = height / outer.rows;
    const ids = groups.get(key)!;
    const inner = bestGrid(ids.length, cellW, cellH, IDEAL_ASPECT);
    const box: GroupBox = { key, rows: chunk(ids, inner.cols) };
    (rows[r] ??= []).push(box);
  });

  const signature = rows.map((row) => row.map((g) => g.key + ':' + g.rows.map((r) => r.join(',')).join('/')).join('|')).join('#');
  return { rows, signature };
}

/** Picks columns x rows for n cells in a w x h area so each cell is closest to the ideal aspect. */
export function bestGrid(n: number, w: number, h: number, ideal: number): { cols: number; rows: number } {
  if (n <= 1) return { cols: 1, rows: 1 };
  let best = { cols: 1, rows: n, score: Infinity };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    if ((rows - 1) * cols >= n) continue; // would leave a whole empty row
    const aspect = w / cols / (h / rows);
    const empty = rows * cols - n;
    const score = Math.abs(Math.log(aspect / ideal)) + empty * 0.05;
    if (score < best.score) best = { cols, rows, score };
  }
  return { cols: best.cols, rows: best.rows };
}

/** IPv4 numerically, then IPv6, then host names alphabetically. */
export function compareAddress(a: string, b: string): number {
  const ka = addressKey(a);
  const kb = addressKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function addressKey(s: string): string {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (v4) return '0' + v4.slice(1).map((o) => o.padStart(3, '0')).join('.');
  if (s.includes(':')) return '1' + expandV6(s);
  return '2' + s.toLowerCase();
}

function expandV6(s: string): string {
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = s.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((p) => p.padStart(4, '0')).join(':');
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Stable accent color per group, so a host keeps its color across tabs, panes and restarts. */
export function groupColor(key: string): string {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  // Hues 30°–330° only: red is kept for errors and disconnected terminals.
  return `hsl(${30 + ((h >>> 0) % 300)} 62% 58%)`;
}

// ERROR and WARN stand out in terminal output, like in MobaXterm. Nothing is changed in the data
// the server sent: matching words get a colour on top (xterm.js decorations), only in the normal
// screen (vim, less, htop... use the alternate screen and are left alone).
import type { IDecoration, IMarker, Terminal } from '@xterm/xterm';

export type Kind = 'error' | 'warn';

const RULES: { kind: Kind; re: RegExp }[] = [
  { kind: 'error', re: /\b(?:error|fatal|critical|failed|failure|panic)\b/gi },
  { kind: 'warn', re: /\b(?:warn|warning)\b/gi },
];

/** Keyword matches in one line of text: [start, end) character offsets. */
export function findKeywords(text: string): { start: number; end: number; kind: Kind }[] {
  const out: { start: number; end: number; kind: Kind }[] = [];
  for (const { kind, re } of RULES) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) out.push({ start: m.index, end: m.index + m[0].length, kind });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Lines scanned at most per pass: a flood of output only gets its last lines coloured. */
const MAX_LINES = 1000;

export class KeywordHighlighter {
  private readonly decos: { marker: IMarker; deco: IDecoration }[] = [];
  /** The last line scanned (moves with the buffer as old lines are dropped). */
  private lastEnd: IMarker | null = null;
  private timer = 0;

  constructor(
    private readonly term: Terminal,
    private readonly enabled: () => boolean,
    private readonly colors: () => Record<Kind, string>,
  ) {
    term.onWriteParsed(() => this.schedule());
  }

  private schedule(): void {
    if (!this.timer) this.timer = window.setTimeout(() => ((this.timer = 0), this.scan()), 80);
  }

  /** Settings changed (on/off, theme colours): recolour what is on screen. */
  refresh(): void {
    this.clear();
    this.scan();
  }

  clear(): void {
    for (const d of this.decos) d.marker.dispose();
    this.decos.length = 0;
    this.lastEnd?.dispose();
    this.lastEnd = null;
  }

  private scan(): void {
    const b = this.term.buffer.active;
    if (!this.enabled() || b.type !== 'normal') return;
    const cursor = b.baseY + b.cursorY;
    // New lines since last time, and the whole screen (programs rewrite lines above the cursor:
    // progress bars, `clear`...). Scrollback above the screen does not change.
    const lastEnd = this.lastEnd && !this.lastEnd.isDisposed ? this.lastEnd.line : 0;
    const from = Math.max(0, Math.min(lastEnd, b.baseY), cursor - MAX_LINES);
    // Drop decorations of the lines about to be scanned again (decos are kept in line order).
    while (this.decos.length) {
      const last = this.decos[this.decos.length - 1];
      if (!last.marker.isDisposed && last.marker.line < from) break;
      last.marker.dispose();
      this.decos.pop();
    }
    const colors = this.colors();
    for (let y = from; y <= cursor; y++) {
      const line = b.getLine(y);
      if (!line) continue;
      // Most lines have no keyword: a plain text check first, cell by cell only when one matches.
      // This runs after every bit of output, the echo of each key included.
      if (!findKeywords(line.translateToString(true)).length) continue;
      // Characters → cells (wide characters take two cells).
      let text = '';
      const cellOf: number[] = [];
      for (let x = 0; x < line.length; x++) {
        const cell = line.getCell(x);
        if (!cell || cell.getWidth() === 0) continue;
        const ch = cell.getChars() || ' ';
        for (let i = 0; i < ch.length; i++) cellOf.push(x);
        text += ch;
      }
      for (const m of findKeywords(text)) {
        const x = cellOf[m.start];
        const width = cellOf[m.end - 1] - x + 1;
        const marker = this.term.registerMarker(y - cursor);
        if (!marker) continue;
        const deco = this.term.registerDecoration({ marker, x, width, foregroundColor: colors[m.kind], layer: 'top' });
        if (deco) this.decos.push({ marker, deco });
        else marker.dispose();
      }
    }
    this.lastEnd?.dispose();
    this.lastEnd = this.term.registerMarker(0) ?? null;
    // Lines that left the buffer took their markers along: forget them.
    if (this.decos.length > 4 * MAX_LINES) this.decos.splice(0, this.decos.findIndex((d) => !d.marker.isDisposed));
  }
}

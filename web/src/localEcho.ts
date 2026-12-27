// Instant local echo, like Mosh: on a slow connection the letters you type show at once, and the
// server's own echo takes their place when it arrives. The letters are drawn ON TOP of the terminal
// and never written into it, so a wrong guess can't leave anything behind.
import type { Terminal } from '@xterm/xterm';

/** What the predictor needs to know about the screen. */
export interface EchoScreen {
  cols: number;
  cursorX: number;
  /** Line of the cursor in the whole buffer. */
  row: number;
  /** The character in a cell of the cursor's line; ' ' when empty. */
  cell(x: number): string;
}

export type EchoMode = 'auto' | 'on' | 'off';

interface Op {
  /** The cell it changes, and where the cursor is afterwards. */
  at: number;
  x: number;
  ch: string;
  erase: boolean;
  time: number;
}

/** Slower than this feels late; below SLOW_OFF it switches off again (two values, so it does not flap). */
const SLOW_ON = 30;
const SLOW_OFF = 20;
/** One cell per character: ASCII and Western European letters. */
const PRINTABLE = /^[\x20-\x7e\u00a1-\u00ac\u00ae-\u02ff]{1,8}$/;

/**
 * Decides what to show. Nothing is shown until the server has echoed one letter exactly where it was
 * expected, and Enter, arrows and control keys start over. So a password prompt, which echoes
 * nothing, never shows what you type.
 */
export class EchoPredictor {
  private ops: Op[] = [];
  private row = 0;
  /** Where typing started: deleting further left would reach the prompt. */
  private minX = 0;
  private confident = false;
  private blocked = false;
  private staleUntil = 0;
  private slow = false;
  /** Smoothed time from key to echo (ms); 0 = not measured yet. */
  rtt = 0;

  get pending(): boolean {
    return this.ops.length > 0;
  }

  input(data: string, s: EchoScreen, now: number): void {
    const erase = data === '\x7f';
    if (!erase && !PRINTABLE.test(data)) return this.reset(now);
    if (this.blocked) return;
    if (now < this.staleUntil) {
      // The effect of an earlier key (Enter, an arrow) is still on its way: the cursor is not where it will be.
      this.staleUntil = now + this.grace();
      return;
    }
    if (this.ops.length && s.row !== this.row) return this.reset(now);
    if (!this.ops.length) {
      if (this.confident && s.row !== this.row) return this.reset(now);
      if (!this.confident) {
        this.minX = s.cursorX;
        for (let x = s.cursorX; x < Math.min(s.cols, s.cursorX + 8); x++) {
          if (s.cell(x) !== ' ') {
            this.blocked = true; // in the middle of a line: letters push the rest along
            return;
          }
        }
      }
      this.row = s.row;
    }
    let x = this.ops.length ? this.ops[this.ops.length - 1].x : s.cursorX;
    if (erase) {
      if (x <= this.minX) return this.reset(now);
      this.ops.push({ at: x - 1, x: x - 1, ch: ' ', erase, time: now });
      return;
    }
    for (const ch of data) {
      if (x + 1 >= s.cols) return this.reset(now); // about to wrap
      this.ops.push({ at: x, x: x + 1, ch, erase, time: now });
      x++;
    }
  }

  /** The server printed something: whatever it confirms no longer needs guessing. */
  output(s: EchoScreen, now: number): void {
    if (!this.ops.length) return;
    if (s.row !== this.row) return this.reset(now);
    for (let i = this.ops.length - 1; i >= 0; i--) {
      const op = this.ops[i];
      if (op.x !== s.cursorX || (op.erase ? !this.confident : s.cell(op.at) !== op.ch)) continue;
      if (!op.erase) {
        this.confident = true;
        const sample = now - op.time;
        this.rtt = this.rtt ? this.rtt * 0.8 + sample * 0.2 : sample;
        this.slow = this.rtt > (this.slow ? SLOW_OFF : SLOW_ON);
      }
      this.ops.splice(0, i + 1);
      return;
    }
  }

  /** When the oldest guess counts as wrong. */
  deadline(): number {
    return this.ops.length ? this.ops[0].time + (this.rtt ? Math.max(400, this.rtt * 3) : 3000) : Infinity;
  }

  reset(now: number): void {
    this.ops = [];
    this.confident = false;
    this.blocked = false;
    this.staleUntil = now + this.grace();
  }

  private grace(): number {
    return this.rtt ? Math.max(30, this.rtt * 1.5) : 300;
  }

  /** Cells to draw over the line, and the cursor; null = nothing. */
  shown(always: boolean): { row: number; cells: Map<number, string>; cursorX: number } | null {
    if (!this.ops.length || !this.confident || !(always || this.slow)) return null;
    const cells = new Map<number, string>();
    for (const op of this.ops) cells.set(op.at, op.ch);
    return { row: this.row, cells, cursorX: this.ops[this.ops.length - 1].x };
  }
}

/** Connects the predictor to one xterm.js terminal and draws what it shows. */
export class LocalEcho {
  private readonly predictor = new EchoPredictor();
  private layer: HTMLDivElement | null = null;
  private timer = 0;
  private cursorHidden = false;

  constructor(private readonly term: Terminal, private readonly mode: () => EchoMode) {
    // Programs that draw their own cursor hide the real one: there is no telling where letters go.
    const cursor = (hidden: boolean) => (params: (number | number[])[]) => {
      if (params.includes(25)) this.cursorHidden = hidden;
      return false; // xterm.js handles it as usual
    };
    term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, cursor(true));
    term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, cursor(false));
  }

  input(data: string): void {
    if (this.mode() === 'off') {
      if (this.predictor.pending) this.reset();
      return;
    }
    const b = this.term.buffer.active;
    if (b.type !== 'normal' || this.cursorHidden || b.viewportY !== b.baseY) return this.reset();
    this.predictor.input(data, this.screen(), performance.now());
    this.draw();
    this.watch();
  }

  /** Called when output has been parsed. */
  output(): void {
    if (!this.predictor.pending) return;
    if (this.cursorHidden || this.term.buffer.active.type !== 'normal') return this.reset();
    this.predictor.output(this.screen(), performance.now());
    this.draw();
  }

  /** Something was sent that did not come from the keyboard, or the shell is a new one. */
  reset(): void {
    this.predictor.reset(performance.now());
    this.draw();
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.layer?.remove();
  }

  private watch(): void {
    if (this.timer || !this.predictor.pending) return;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      if (performance.now() >= this.predictor.deadline()) this.reset();
      else this.watch();
    }, Math.max(20, this.predictor.deadline() - performance.now()));
  }

  private screen(): EchoScreen {
    const b = this.term.buffer.active;
    const line = b.getLine(b.baseY + b.cursorY);
    return { cols: this.term.cols, cursorX: b.cursorX, row: b.baseY + b.cursorY, cell: (x) => line?.getCell(x)?.getChars() || ' ' };
  }

  private draw(): void {
    const p = this.predictor.shown(this.mode() === 'on');
    const screen = p && this.term.element?.querySelector<HTMLElement>('.xterm-screen');
    const b = this.term.buffer.active;
    if (!p || !screen || b.viewportY !== b.baseY) {
      this.layer?.replaceChildren();
      return;
    }
    if (!this.layer) {
      this.layer = document.createElement('div');
      this.layer.className = 'local-echo';
      this.layer.setAttribute('aria-hidden', 'true');
    }
    if (this.layer.parentElement !== screen) screen.append(this.layer);
    const w = screen.clientWidth / this.term.cols, hgt = screen.clientHeight / this.term.rows;
    const o = this.term.options, theme = o.theme ?? {};
    const bg = theme.background ?? '#000', fg = theme.foreground ?? '#fff', cur = theme.cursor ?? fg;
    // The real cursor is still where the server left it: cover it.
    if (!p.cells.has(b.cursorX)) p.cells.set(b.cursorX, this.screen().cell(b.cursorX));
    if (!p.cells.has(p.cursorX)) p.cells.set(p.cursorX, ' ');
    const spans = [...p.cells].map(([x, ch]) => {
      const span = document.createElement('span');
      const at = x === p.cursorX, block = at && o.cursorStyle === 'block';
      span.textContent = ch;
      Object.assign(span.style, {
        left: x * w + 'px', width: w + 'px', height: hgt + 'px', lineHeight: hgt + 'px',
        background: block ? cur : bg, color: block ? bg : fg,
        boxShadow: !at || block ? '' : o.cursorStyle === 'bar' ? `inset 1px 0 ${cur}` : `inset 0 -1px ${cur}`,
      });
      return span;
    });
    Object.assign(this.layer.style, { top: (p.row - b.viewportY) * hgt + 'px', fontFamily: o.fontFamily ?? '', fontSize: (o.fontSize ?? 14) + 'px' });
    this.layer.replaceChildren(...spans);
  }
}

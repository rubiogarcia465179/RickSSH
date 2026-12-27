import { describe, expect, it } from 'vitest';
import { EchoPredictor, type EchoScreen } from './localEcho';

/** A one-line fake terminal: "server" output is applied with print/erase. */
class Line implements EchoScreen {
  cols = 80;
  row = 5;
  cursorX: number;
  constructor(public text: string) {
    this.cursorX = text.length;
  }
  cell(x: number): string {
    return this.text[x] ?? ' ';
  }
  print(s: string): void {
    this.text = this.text.slice(0, this.cursorX) + s;
    this.cursorX += s.length;
  }
  erase(): void {
    this.cursorX--;
    this.text = this.text.slice(0, this.cursorX);
  }
}

/** Types one letter and lets the server echo it `rtt` ms later. */
function confirmed(rtt: number): { p: EchoPredictor; s: Line; now: number } {
  const p = new EchoPredictor(), s = new Line('$ ');
  p.input('l', s, 1000);
  expect(p.shown(false)).toBeNull(); // nothing is shown before the server has echoed once
  s.print('l');
  p.output(s, 1000 + rtt);
  return { p, s, now: 1000 + rtt };
}

describe('EchoPredictor', () => {
  it('shows letters at once after the first echo on a slow connection', () => {
    const { p, s, now } = confirmed(120);
    p.input('s', s, now + 10);
    p.input(' ', s, now + 20);
    const shown = p.shown(false)!;
    expect([...shown.cells]).toEqual([[3, 's'], [4, ' ']]);
    expect(shown.cursorX).toBe(5);
    s.print('s');
    p.output(s, now + 130);
    expect([...p.shown(false)!.cells]).toEqual([[4, ' ']]);
  });

  it('stays out of the way on a fast connection, unless set to always', () => {
    const { p, s, now } = confirmed(5);
    p.input('s', s, now + 10);
    expect(p.shown(false)).toBeNull();
    expect(p.shown(true)).not.toBeNull();
  });

  it('never shows what is typed at a password prompt', () => {
    const { p, s, now } = confirmed(120);
    p.input('\r', s, now + 10);
    const password = new Line('Password: ');
    password.row = 6;
    for (const [i, ch] of [...'secret'].entries()) {
      p.input(ch, password, now + 1000 + i * 50);
      expect(p.shown(true)).toBeNull();
    }
  });

  it('deletes at once, but never into the prompt', () => {
    const { p, s, now } = confirmed(120);
    p.input('s', s, now + 10);
    p.input('\x7f', s, now + 20);
    expect(p.shown(false)!.cursorX).toBe(3);
    p.input('\x7f', s, now + 30);
    expect(p.shown(false)!.cursorX).toBe(2);
    p.input('\x7f', s, now + 40);
    expect(p.shown(false)).toBeNull();
  });

  it('gives up in the middle of a line, on other keys and when the cursor moves to another line', () => {
    const p = new EchoPredictor(), mid = new Line('$ ls -la');
    mid.cursorX = 3;
    p.input('x', mid, 1000);
    expect(p.pending).toBe(false);
    for (const change of [(q: EchoPredictor, s: Line, t: number) => q.input('\x1b[A', s, t), (q: EchoPredictor, s: Line, t: number) => ((s.row = 9), q.output(s, t))]) {
      const c = confirmed(120);
      c.p.input('s', c.s, c.now + 10);
      expect(c.p.pending).toBe(true);
      change(c.p, c.s, c.now + 20);
      expect(c.p.pending).toBe(false);
    }
  });
});

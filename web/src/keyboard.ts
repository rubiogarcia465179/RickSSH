// Keys the classic terminal encoding cannot tell apart (Shift+Enter is Enter, Ctrl+I is Tab, Esc is
// the start of any other key). A program that wants them asks, in one of two ways:
//  - the Kitty keyboard protocol, its first level ("disambiguate escape codes"): Claude Code, Neovim, fish, Helix...
//  - xterm's modifyOtherKeys: Vim, Emacs, tmux...
// Nothing changes for programs that don't ask. xterm.js 6 has neither.
import type { Terminal } from '@xterm/xterm';

export interface Key {
  key: string;
  code: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  getModifierState?(name: string): boolean;
}

const NAMED: Record<string, number> = { Enter: 13, Tab: 9, Backspace: 127, Escape: 27 };
/** The only Kitty flag offered. Programs ask which flags they got and do without the rest. */
const DISAMBIGUATE = 1;
const MAX_STACK = 16;

/** The sequence for a key, or null when the classic encoding (xterm.js) is right. */
export function encodeKey(e: Key, kitty: number, otherKeys: number, mac = false): string | null {
  // AltGr types characters (it reports Ctrl+Alt on Windows); Cmd and Win belong to the system.
  if ((!kitty && !otherKeys) || e.metaKey || e.isComposing || e.getModifierState?.('AltGraph')) return null;
  const mods = 1 + (e.shiftKey ? 1 : 0) + (e.altKey ? 2 : 0) + (e.ctrlKey ? 4 : 0);
  const named = NAMED[e.key];
  const char = [...e.key].length === 1;
  // On a Mac, Option types characters too (Option+E, "€").
  if (char && ((!e.ctrlKey && !e.altKey) || (mac && e.altKey && !e.ctrlKey && e.key > '~'))) return null;

  if (kitty & DISAMBIGUATE) {
    if (e.key === 'Escape') return mods === 1 ? '\x1b[27u' : `\x1b[27;${mods}u`;
    if (named) return mods === 1 ? null : `\x1b[${named};${mods}u`;
    if (e.key === 'F3' && mods > 1) return `\x1b[13;${mods}~`; // the classic one reads as a cursor position report
    return char ? `\x1b[${unshifted(e)};${mods}u` : null;
  }

  if (named) {
    if (mods === 1 || e.key === 'Escape' || (e.key === 'Tab' && mods === 2)) return null;
    if (e.key === 'Backspace' && otherKeys < 2) return null;
    return `\x1b[27;${mods};${named}~`;
  }
  if (!char) return null;
  // Level 1 leaves alone what has a classic code: Ctrl+letter and Alt+key.
  if (otherKeys < 2 && (!e.ctrlKey || /^[a-z@[\\\]^_ ]$/i.test(e.key))) return null;
  return `\x1b[27;${mods};${e.key.codePointAt(0)}~`;
}

/** Kitty names a key by what it types without Shift. */
function unshifted(e: Key): number {
  const digit = /^Digit(\d)$/.exec(e.code);
  const key = e.shiftKey && digit ? digit[1] : e.key.toLowerCase();
  return key.codePointAt(0)!;
}

/** What the programs in one terminal asked for. */
export class KeyboardProtocol {
  // The normal and the alternate screen each have their own, so a full-screen program can't leave its choice behind.
  private stacks = { normal: [0], alternate: [0] };
  private otherKeys = 0;

  constructor(private readonly term: Terminal) {
    const first = (params: (number | number[])[], i: number, fallback: number) => (typeof params[i] === 'number' && (params[i] as number) > 0 ? (params[i] as number) : fallback);
    const parser = term.parser;
    parser.registerCsiHandler({ prefix: '>', final: 'u' }, (p) => {
      const s = this.stack;
      s.push(first(p, 0, 0) & DISAMBIGUATE);
      if (s.length > MAX_STACK) s.shift();
      return true;
    });
    parser.registerCsiHandler({ prefix: '<', final: 'u' }, (p) => {
      const s = this.stack;
      s.splice(Math.max(0, s.length - first(p, 0, 1)));
      if (!s.length) s.push(0);
      return true;
    });
    parser.registerCsiHandler({ prefix: '=', final: 'u' }, (p) => {
      const s = this.stack;
      const flags = first(p, 0, 0) & DISAMBIGUATE;
      const mode = first(p, 1, 1);
      const now = s[s.length - 1];
      s[s.length - 1] = mode === 2 ? now | flags : mode === 3 ? now & ~flags : flags;
      return true;
    });
    parser.registerCsiHandler({ prefix: '?', final: 'u' }, () => {
      term.input(`\x1b[?${this.kitty}u`, false);
      return true;
    });
    parser.registerCsiHandler({ prefix: '>', final: 'm' }, (p) => {
      if (p[0] === 4) this.otherKeys = Math.min(2, first(p, 1, 0));
      else if (!first(p, 0, 0)) this.otherKeys = 0; // no resource named: all back to normal
      return true;
    });
    parser.registerCsiHandler({ prefix: '?', final: 'm' }, (p) => {
      if (p[0] === 4) term.input(`\x1b[>4;${this.otherKeys}m`, false);
      return true;
    });
    parser.registerEscHandler({ final: 'c' }, () => {
      this.reset();
      return false; // xterm.js resets the rest
    });
  }

  private get stack(): number[] {
    return this.stacks[this.term.buffer.active.type];
  }

  get kitty(): number {
    return this.stack[this.stack.length - 1];
  }

  /** The sequence to send for this key press, or null to leave it to xterm.js. */
  encode(e: KeyboardEvent, mac: boolean): string | null {
    return e.type === 'keydown' ? encodeKey(e, this.kitty, this.otherKeys, mac) : null;
  }

  /** The program is gone (back at the shell's prompt, or a new connection): one that crashed did not clean up. */
  reset(): void {
    this.stacks = { normal: [0], alternate: [0] };
    this.otherKeys = 0;
  }
}

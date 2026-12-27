import { describe, expect, it } from 'vitest';
import { encodeKey, KeyboardProtocol, type Key } from './keyboard';

const k = (key: string, mods = '', code = ''): Key => ({
  key, code, shiftKey: mods.includes('s'), altKey: mods.includes('a'), ctrlKey: mods.includes('c'), metaKey: mods.includes('m'),
});

describe('encodeKey', () => {
  it('changes nothing for programs that did not ask', () => {
    expect(encodeKey(k('Enter', 's'), 0, 0)).toBeNull();
    expect(encodeKey(k('Escape'), 0, 0)).toBeNull();
  });

  it('kitty: tells apart what the classic encoding mixes up', () => {
    expect(encodeKey(k('Enter', 's'), 1, 0)).toBe('\x1b[13;2u');
    expect(encodeKey(k('Escape'), 1, 0)).toBe('\x1b[27u');
    expect(encodeKey(k('i', 'c'), 1, 0)).toBe('\x1b[105;5u');
    expect(encodeKey(k('Tab', 's'), 1, 0)).toBe('\x1b[9;2u');
    expect(encodeKey(k('A', 'cs'), 1, 0)).toBe('\x1b[97;6u');
    expect(encodeKey(k('!', 'cs', 'Digit1'), 1, 0)).toBe('\x1b[49;6u');
  });

  it('kitty: text, plain Enter and arrows stay classic', () => {
    for (const e of [k('a'), k('A', 's'), k('Enter'), k('Tab'), k('Backspace'), k('ArrowUp', 'c'), k('Shift', 's')]) expect(encodeKey(e, 1, 0)).toBeNull();
  });

  it('modifyOtherKeys: level 1 keeps the classic codes, level 2 does not', () => {
    expect(encodeKey(k('Enter', 's'), 0, 1)).toBe('\x1b[27;2;13~');
    expect(encodeKey(k('c', 'c'), 0, 1)).toBeNull();
    expect(encodeKey(k('c', 'c'), 0, 2)).toBe('\x1b[27;5;99~');
    expect(encodeKey(k('1', 'c'), 0, 1)).toBe('\x1b[27;5;49~');
    expect(encodeKey(k('Tab', 's'), 0, 2)).toBeNull();
    expect(encodeKey(k('Escape'), 0, 2)).toBeNull();
  });

  it('never takes AltGr, Option characters, Cmd/Win or a composition', () => {
    expect(encodeKey({ ...k('@', 'ca'), getModifierState: (n) => n === 'AltGraph' }, 1, 0)).toBeNull();
    expect(encodeKey(k('€', 'a'), 1, 0, true)).toBeNull();
    expect(encodeKey(k('c', 'm'), 1, 0)).toBeNull();
    expect(encodeKey({ ...k('a', 'c'), isComposing: true }, 1, 0)).toBeNull();
  });
});

describe('KeyboardProtocol', () => {
  const make = () => {
    const csi = new Map<string, (p: number[]) => boolean>();
    const sent: string[] = [];
    const active = { type: 'normal' as 'normal' | 'alternate' };
    const term = {
      buffer: { active }, input: (d: string) => sent.push(d),
      parser: { registerCsiHandler: (id: { prefix: string; final: string }, fn: (p: number[]) => boolean) => csi.set(id.prefix + id.final, fn), registerEscHandler: () => {} },
    };
    const p = new KeyboardProtocol(term as never);
    return { p, sent, active, run: (id: string, ...params: number[]) => csi.get(id)!(params) };
  };

  it('push, query, pop', () => {
    const { p, sent, run } = make();
    run('>u', 31); // asks for everything: gets the level that is there
    run('?u', 0);
    expect(sent).toEqual(['\x1b[?1u']);
    run('<u', 0);
    expect(p.kitty).toBe(0);
    run('<u', 9); // more than there are
    expect(p.kitty).toBe(0);
  });

  it('each screen has its own, and reset clears both', () => {
    const { p, active, run } = make();
    active.type = 'alternate';
    run('=u', 1, 1);
    expect(p.kitty).toBe(1);
    active.type = 'normal';
    expect(p.kitty).toBe(0);
    active.type = 'alternate';
    p.reset();
    expect(p.kitty).toBe(0);
  });
});

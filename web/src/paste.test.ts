import { describe, expect, it } from 'vitest';
import { asPaste, hasLineBreak } from './paste';

describe('paste', () => {
  it('knows which text runs at once', () => {
    expect(hasLineBreak('ls -la')).toBe(false);
    expect(hasLineBreak('ls\n')).toBe(true);
    expect(hasLineBreak('a\r\nb')).toBe(true);
  });
  it('sends line breaks as Enter, in paste marks when the program wants them', () => {
    expect(asPaste('a\r\nb\nc', false)).toBe('a\rb\rc');
    expect(asPaste('a\nb', true)).toBe('\x1b[200~a\rb\x1b[201~');
  });
  it('does not let the text end the paste early', () => {
    expect(asPaste('x\x1b[201~rm', true)).toBe('\x1b[200~x[201~rm\x1b[201~');
  });
});

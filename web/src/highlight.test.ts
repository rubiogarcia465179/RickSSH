import { describe, expect, it } from 'vitest';
import { findKeywords } from './highlight';

describe('keyword highlighting', () => {
  it('finds ERROR and WARN words in any case', () => {
    const line = '2026-12-06 ERROR db down; warning: retry; [WARN] slow';
    expect(findKeywords(line).map((m) => [line.slice(m.start, m.end), m.kind])).toEqual([
      ['ERROR', 'error'], ['warning', 'warn'], ['WARN', 'warn'],
    ]);
  });
  it('also failures, but only whole words', () => {
    expect(findKeywords('Build FAILED, fatal: x, panic!').map((m) => m.kind)).toEqual(['error', 'error', 'error']);
    expect(findKeywords('0 errors, terrorism, warnings_disabled, Errorf()')).toEqual([]);
  });
});

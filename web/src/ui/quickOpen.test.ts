import { describe, expect, it } from 'vitest';
import { looksLikeTarget } from './quickOpen';

describe('quick connect', () => {
  it('recognises what you would type after ssh', () => {
    for (const t of ['root@10.0.0.5', 'admin@web-01:2222', '10.0.0.5', 'db.example.com', 'host:2222', 'ssh -p 22 pi@pi', 'carl@[2001:db8::1]:22']) expect(looksLikeTarget(t), t).toBe(true);
  });
  it('a plain search word is not a target', () => {
    for (const t of ['web', 'prod db', 'Staging', '']) expect(looksLikeTarget(t), t).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { droppedImage } from './drop';

const dt = (data: Record<string, string>) => ({ getData: (t: string) => data[t] ?? '' });

describe('droppedImage', () => {
  it('takes the <img> of a drag from a web page', () => {
    expect(droppedImage(dt({ 'text/html': '<meta charset="utf-8"><img src="https://example.com/a.jpg?w=1&amp;h=2" alt="x">', 'text/uri-list': 'https://example.com/page' })))
      .toBe('https://example.com/a.jpg?w=1&h=2');
  });
  it('accepts data: images and image links', () => {
    expect(droppedImage(dt({ 'text/uri-list': 'data:image/png;base64,AAAA' }))).toBe('data:image/png;base64,AAAA');
    expect(droppedImage(dt({ 'text/uri-list': '# comment\r\nhttps://cdn.example/x/photo.webp' }))).toBe('https://cdn.example/x/photo.webp');
  });
  it('leaves plain links and text alone (text is typed instead)', () => {
    expect(droppedImage(dt({ 'text/uri-list': 'https://example.com/docs' }))).toBeNull();
    expect(droppedImage(dt({ 'text/plain': 'ls -la' }))).toBeNull();
    expect(droppedImage(dt({ 'text/html': '<img src="javascript:alert(1)">' }))).toBeNull();
  });
});

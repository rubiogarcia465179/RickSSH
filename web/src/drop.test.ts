import { describe, expect, it } from 'vitest';
import { droppedImage, imagePathsText, localPathsText } from './drop';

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

describe('imagePathsText', () => {
  it('gives the full paths of the pictures only, a space after each', () => {
    expect(imagePathsText(['/home/me/a.png', '/home/me/notes.txt', '/home/me/B.JPG'])).toBe('/home/me/a.png /home/me/B.JPG ');
    expect(imagePathsText(['/home/me/notes.txt'])).toBe('');
  });
  it('escapes what the shell would interpret, keeps accents', () => {
    expect(imagePathsText(["/tmp/my photo (1) $x's.png"])).toBe("/tmp/my\\ photo\\ \\(1\\)\\ \\$x\\'s.png ");
    expect(imagePathsText(['/tmp/niño.png'])).toBe('/tmp/niño.png ');
  });
  it('never types a name with a line break or an escape', () => {
    expect(imagePathsText(['/tmp/a\nrm.png', '/tmp/\x1b[201~b.png'])).toBe('');
  });
});

describe('localPathsText', () => {
  it('writes a path the way each local shell reads it', () => {
    const p = ["C:\\My Files\\it's.png"];
    expect(localPathsText(p, 'pwsh')).toBe("'C:\\My Files\\it''s.png' ");
    expect(localPathsText(['C:\\a b.txt'], 'cmd')).toBe('"C:\\a b.txt" ');
    expect(localPathsText(p, 'wsl:Ubuntu')).toBe("/mnt/c/My\\ Files/it\\'s.png ");
    expect(localPathsText(['\\\\wsl.localhost\\Ubuntu\\home\\me\\a.png'], 'wsl:Ubuntu')).toBe('/home/me/a.png ');
    expect(localPathsText(['C:\\a\nb'], 'cmd')).toBe('');
  });
});

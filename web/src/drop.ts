// What a drag from outside the app carries, when it has no file attached.

/** The image in a drag from a web page (no file attached): its data: or http(s) address, if any. */
export function droppedImage(dt: Pick<DataTransfer, 'getData'>): string | null {
  const html = dt.getData('text/html');
  const img = /<img[^>]+src\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
  if (img && /^(data:image\/|https?:\/\/)/i.test(img)) return img.replace(/&amp;/g, '&');
  const uri = dt.getData('text/uri-list').split(/\r?\n/).find((l) => l && !l.startsWith('#'))?.trim();
  if (uri && (/^data:image\//i.test(uri) || /^https?:\/\/\S+\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|tiff?)(\?\S*)?$/i.test(uri))) return uri;
  return null;
}

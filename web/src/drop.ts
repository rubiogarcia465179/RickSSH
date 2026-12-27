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

const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|avif|heic|tiff?)$/i;

/**
 * What to paste in the terminal for pictures uploaded to the server: their full paths, escaped for the
 * shell and with a space after each, like a local terminal does on a drop. Other files give nothing.
 */
export function imagePathsText(paths: string[]): string {
  return paths
    .filter((p) => IMAGE.test(p) && !/[\x00-\x1f\x7f-\x9f]/.test(p)) // a line break in a name would press Enter
    .map((p) => p.replace(/[^\p{L}\p{M}\p{N}_@%+=:,./-]/gu, '\\$&') + ' ')
    .join('');
}

/**
 * Files dropped or pasted on a shell of this computer, as that shell writes them: WSL sees C:\ as
 * /mnt/c, and its own files (\\wsl.localhost\Ubuntu\home) without the prefix.
 */
export function localPathsText(paths: string[], shell: string): string {
  return paths
    .filter((p) => !/[\x00-\x1f\x7f-\x9f]/.test(p))
    .map((p) => {
      if (shell.startsWith('wsl:')) {
        const linux = p
          .replace(/^\\\\wsl(\.localhost|\$)\\[^\\]+/i, '')
          .replace(/^([a-z]):/i, (_, d: string) => '/mnt/' + d.toLowerCase())
          .replace(/\\/g, '/');
        return linux.replace(/[^\p{L}\p{M}\p{N}_@%+=:,./-]/gu, '\\$&') + ' ';
      }
      if (/^[\p{L}\p{N}_:\\./-]+$/u.test(p)) return p + ' ';
      return (shell === 'cmd' ? `"${p}"` : `'${p.replace(/['\u2018\u2019\u201a\u201b]/g, '$&$&')}'`) + ' ';
    })
    .join('');
}

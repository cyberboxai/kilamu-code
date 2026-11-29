import { KilamuError } from '../../core/errors.ts';

/**
 * Minimal reader for the uncompressed tar of an npm package (ustar, with pax and GNU long-name
 * records). Returns regular files only; links, devices and directories are ignored, so nothing in
 * the archive can point outside it.
 */
export function readTar(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let off = 0;
  let longName: string | null = null;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break; // end-of-archive marker
    const field = (start: number, len: number) => header.subarray(start, start + len).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(field(124, 12).trim() || '0', 8);
    if (!Number.isFinite(size) || size < 0) throw new KilamuError('TREESITTER_ARCHIVE', 'Malformed tar header (size)');
    const type = String.fromCharCode(header[156] ?? 0);
    const body = buf.subarray(off + 512, off + 512 + size);
    if (body.length !== size) throw new KilamuError('TREESITTER_ARCHIVE', 'Truncated tar archive');
    const prefix = field(345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100));
    longName = null;
    if (type === 'x') {
      const path = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1];
      if (path) longName = path;
    } else if (type === 'L') {
      longName = body.toString('utf8').replace(/\0.*$/s, '');
    } else if (type === '0' || type === '\0') {
      files.set(name, Buffer.from(body));
    }
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

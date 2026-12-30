// Append one line to a JSON-lines file that several processes write (the call log, a claim file).
// A killed writer or a full disk can leave half a line at the end. The next line then starts on a
// line of its own; the half line stays where it is, since the readers skip it.

import fs from 'node:fs';

/** Read `length` bytes from `start`, or as many as the file holds. */
function readAt(fd, start, length) {
  const buf = Buffer.alloc(length);
  let got = 0;
  while (got < length) {
    const n = fs.readSync(fd, buf, got, length - got, start + got);
    if (n === 0) break;
    got += n;
  }
  return buf.subarray(0, got).toString('utf8');
}

/** Append `line` (no newline in it) to `file`. Throws unless the line can be read back whole. */
export function appendLine(file, line) {
  const fd = fs.openSync(file, 'a+');
  try {
    const { size } = fs.fstatSync(fd);
    const halfLine = size > 0 && readAt(fd, size - 1, 1) !== '\n';
    // The newline that ends a half line goes in the same single write, so two writers never mix.
    // A short write is not continued: the rest could land after another writer's line.
    const data = Buffer.from(`${halfLine ? '\n' : ''}${line}\n`);
    const written = fs.writeSync(fd, data);
    if (written !== data.length) throw new Error(`only ${written} of ${data.length} bytes were written`);
    // Another writer may have appended since the size was read, so look for the line, not for the end.
    const added = readAt(fd, size, fs.fstatSync(fd).size - size);
    if (!`${halfLine ? '' : '\n'}${added}`.includes(`\n${line}\n`)) throw new Error('the line cannot be read back');
  } finally { fs.closeSync(fd); }
}

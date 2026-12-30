#!/usr/bin/env node
// Turns one commit of the private repo into one clean commit in a local public
// folder, or refuses, says why and leaves the folder as it was. It writes that
// folder and one record in the private repo's .git folder: it adds no remote and
// sends nothing anywhere.
//
// The commit is built and checked in a temporary repo first. The target gets
// the finished commit's own objects, so no private object reaches it.
//
// The scan catches accidents, not disguise: it does not decode string escapes
// such as \x41 or \u0041. A person reads the folder before it is published.

import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix, resolve, sep, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { crc32, inflateSync } from 'node:zlib';
import { loadExactStrings, loadPatterns, scanFiles } from './personal-data.mjs';

// The README's own drawings, each by name: an SVG can carry script and links, so
// none ships that a person has not read. test/export-public.test.mjs holds each
// to no script and no address outside itself.
const SVG_DRAWINGS = [
  'ticket-voyage', 'poster-light', 'poster-dark', 'pilot', 'buoy',
  'step-1', 'step-2', 'step-3', 'step-4',
  'stop-1-light', 'stop-2-light', 'stop-3-light', 'stop-4-light', 'stop-5-light', 'stop-6-light', 'stop-7-light',
  'stop-1-dark', 'stop-2-dark', 'stop-3-dark', 'stop-4-dark', 'stop-5-dark', 'stop-6-dark', 'stop-7-dark',
].map((name) => `docs/images/${name}.svg`);
// PNG drawings ship by exact name too, and only if their raw bytes parse as a
// valid PNG with chunks from PNG_CHUNKS (no text, EXIF, time or unknown chunks).
export const PNG_DRAWINGS = [
  'loop-whole-light', 'loop-whole-dark', 'loop-build-light', 'loop-build-dark', 'aboard',
].map((name) => `docs/images/${name}.png`);
const DRAWINGS = [...SVG_DRAWINGS, ...PNG_DRAWINGS];

// The root README's look needs a little HTML: folds, rows with a floating
// drawing, and a drawing for light and one for dark. Only these forms pass, only
// there, and the only addresses in them are the drawings above.
const WORDS = '[^<>`\\[\\](){}\\\\]+';
const ALT = 'alt="[^"<>`{}\\\\]*"';
const DRAWING = `(?:${DRAWINGS.join('|').replace(/\./g, '\\.')})`;
const README_LINE = new RegExp('^ {0,3}(?:' + [
  '</?details>', '</?table>', '</?tr>', '</?td>', '<div align="center">', '</div>', '(?:<h1>)?<picture>', '</picture>(?:</h1>)?',
  ` {0,2}<source media="\\(prefers-color-scheme: dark\\)" srcset="${DRAWING}">`, ` {0,2}<img src="${DRAWING}" ${ALT} width="100%">`,
  `<summary><b>${WORDS}</b></summary>`, `<summary><h3>${WORDS}</h3>(?: &nbsp;·&nbsp; ${WORDS})?</summary>`,
  `<p align="center"><sub>[^<>\`\\[\\]{}\\\\]+</sub></p>`,
].join('|') + ')$');
const FLOATING = new RegExp(`^<img align="left" src="${DRAWING}" ${ALT} width="\\d+"> (?=[^<\\s])`);

// The README with those forms taken out, line for line, for the check of raw
// HTML. A line of HTML goes only when an empty line or another such line follows:
// text in the same HTML block is not Markdown, and its "code" would be live.
// Nothing changes inside a code block: a line standing left of the block ends it
// for GitHub, and the check must still see that line. A floating picture leaves a
// word behind, so what follows it cannot start a code block or anything else.
// A file with a carriage return keeps all its HTML, so all of it is refused.
function withoutReadmeHtml(text) {
  if (text.includes('\r')) return text;
  const rows = text.split('\n');
  let fence;
  return rows.map((row, i) => {
    if (fence) {
      const [, indent, ticks] = fence;
      if (row.startsWith(indent + ticks) && /^[ \t]*$/.test(row.slice((indent + ticks).length))) fence = null;
      return row;
    }
    fence = row.match(FENCE);
    if (fence) return row;
    if (README_LINE.test(row) && (i + 1 === rows.length || rows[i + 1] === '' || README_LINE.test(rows[i + 1]))) return '';
    return row.replace(FLOATING, 'x ');
  }).join('\n');
}

// A drawing ships only if it is made of these and nothing else. An SVG can carry
// script and load from elsewhere, so this lists what may stand in one, and does
// not hunt for what may not: no entity, no backslash, no comment, no other tag or
// attribute, and no address but "#name" in the same file.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_START = `<svg xmlns="${SVG_NS}" `;
const SVG_TAGS = 'svg|title|desc|style|defs|g|path|circle|use|text|linearGradient|radialGradient|stop|clipPath';
const SVG_ATTRIBUTES = 'viewBox|role|aria-labelledby|id|class|style|d|x|y|cx|cy|r|transform|offset|opacity|href|clip-path|data-size'
  + '|fill|fill-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|stroke-dasharray|stroke-opacity|stop-color|stop-opacity'
  + '|font-family|font-size|font-weight|text-anchor';
const SVG_TAG = new RegExp(`</(?:${SVG_TAGS})>|<(?:${SVG_TAGS})(?:\\s+(?:(?:${SVG_ATTRIBUTES})="[^"<>]*"|xmlns="${SVG_NS}"))*\\s*/?>`, 'g');
const CSS_FUNCTIONS = new Set(['', 'translate', 'translateX', 'translateY', 'scale', 'scaleX', 'rotate', 'path', 'url', 'var']);

function drawingProblems(text) {
  if (typeof text !== 'string' || !text.startsWith(SVG_START)) return ['does not start as a drawing'];
  const found = [];
  if (/[\\&\x00-\x08\x0b-\x1f]|\/\*/.test(text)) found.push('has a backslash, an entity, a control character or a CSS comment');
  if (text.replace(SVG_TAG, '').includes('<')) found.push('has a tag or an attribute that is not on the list');
  if (/\/\/|(?:https?|data|javascript|file|ftp):/i.test(text.replaceAll(`xmlns="${SVG_NS}"`, ''))) found.push('has an outside address');
  if (/href="(?!#)|url\((?!#)/.test(text)) found.push('has a link to another file');
  if (/@(?!media |keyframes )/.test(text)) found.push('has a CSS rule that is not on the list');
  if ([...text.matchAll(/([A-Za-z-]*)\(/g)].some((m) => !CSS_FUNCTIONS.has(m[1]))) found.push('has a function that is not on the list');
  return found;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHUNKS = new Set(['IHDR', 'IDAT', 'IEND']);
const PNG_MAX_DIM = 4096;
const PNG_BIT_DEPTHS = new Map([
  [0, new Set([1, 2, 4, 8, 16])],
  [2, new Set([8, 16])],
  [4, new Set([8, 16])],
  [6, new Set([8, 16])],
]);
const PNG_CHANNELS = new Map([[0, 1], [2, 3], [4, 2], [6, 4]]);

// Strict byte-level PNG check: exact signature, well-formed chunks from PNG_CHUNKS
// only (IHDR, IDAT, IEND), valid CRCs, valid IHDR fields, contiguous IDAT whose
// zlib stream inflates cleanly with no trailing input to the exact size IHDR
// implies and valid row filter bytes (0..4), IEND last (0 bytes), and no bytes
// after IEND.
export function pngProblems(bytes) {
  if (!(bytes instanceof Uint8Array)) return ['must be checked as raw bytes, not text'];
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < PNG_SIGNATURE.length || !buf.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return ['does not start with the PNG signature'];
  }
  const found = [];
  let pos = PNG_SIGNATURE.length;
  let chunkIndex = 0;
  let ihdr = null;
  const idatParts = [];
  let idatEnded = false;
  let sawIend = false;
  while (pos < buf.length) {
    if (sawIend) {
      found.push('has bytes after IEND');
      break;
    }
    if (pos + 12 > buf.length) {
      found.push('has a truncated PNG chunk header');
      break;
    }
    const length = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('latin1');
    const dataEnd = pos + 8 + length;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > buf.length) {
      found.push(`chunk ${JSON.stringify(type)} runs past end of file`);
      break;
    }
    if (!PNG_CHUNKS.has(type)) found.push(`has disallowed PNG chunk ${JSON.stringify(type)}`);
    const expected = crc32(buf.subarray(pos + 4, dataEnd)) >>> 0;
    const actual = buf.readUInt32BE(dataEnd);
    if (actual !== expected) found.push(`chunk ${JSON.stringify(type)} has a bad CRC`);
    const data = buf.subarray(pos + 8, dataEnd);
    if (chunkIndex === 0) {
      if (type !== 'IHDR') found.push('first PNG chunk must be IHDR');
      else if (length !== 13) found.push(`IHDR chunk must be 13 bytes, got ${length}`);
      else {
        const width = data.readUInt32BE(0);
        const height = data.readUInt32BE(4);
        const bitDepth = data[8];
        const colourType = data[9];
        const compression = data[10];
        const filter = data[11];
        const interlace = data[12];
        const legalDepths = PNG_BIT_DEPTHS.get(colourType);
        const ihdrErrors = [];
        if (width < 1 || width > PNG_MAX_DIM) ihdrErrors.push(`IHDR width must be 1..${PNG_MAX_DIM}, got ${width}`);
        if (height < 1 || height > PNG_MAX_DIM) ihdrErrors.push(`IHDR height must be 1..${PNG_MAX_DIM}, got ${height}`);
        if (!legalDepths) ihdrErrors.push(`IHDR colour type ${colourType} is not allowed`);
        else if (!legalDepths.has(bitDepth)) ihdrErrors.push(`IHDR bit depth ${bitDepth} is invalid for colour type ${colourType}`);
        if (compression !== 0) ihdrErrors.push(`IHDR compression must be 0, got ${compression}`);
        if (filter !== 0) ihdrErrors.push(`IHDR filter must be 0, got ${filter}`);
        if (interlace !== 0) ihdrErrors.push(`IHDR interlace must be 0, got ${interlace}`);
        if (ihdrErrors.length > 0) found.push(...ihdrErrors);
        else ihdr = { width, height, bitDepth, colourType };
      }
    } else if (type === 'IHDR') {
      found.push('has a duplicate IHDR chunk');
    }
    if (type === 'IDAT') {
      if (idatEnded) found.push('IDAT chunks are not contiguous');
      idatParts.push(data);
    } else if (idatParts.length > 0 && type !== 'IEND') {
      idatEnded = true;
    }
    if (type === 'IEND') {
      sawIend = true;
      if (length !== 0) found.push(`IEND chunk must be 0 bytes, got ${length}`);
    }
    pos = chunkEnd;
    chunkIndex += 1;
  }
  if (!ihdr && !found.some((f) => f.includes('IHDR'))) found.push('missing IHDR chunk');
  if (idatParts.length === 0) found.push('missing IDAT chunk');
  if (!sawIend) found.push('missing IEND chunk');
  if (ihdr && idatParts.length > 0) {
    const idat = Buffer.concat(idatParts);
    const rowBytes = Math.ceil((ihdr.width * PNG_CHANNELS.get(ihdr.colourType) * ihdr.bitDepth) / 8);
    const expectedSize = ihdr.height * (1 + rowBytes);
    try {
      const { buffer: inflated, engine } = inflateSync(idat, { info: true, maxOutputLength: expectedSize });
      if (engine.bytesWritten !== idat.length) found.push('IDAT has bytes after the end of the zlib stream');
      if (inflated.length !== expectedSize) found.push(`IDAT inflates to ${inflated.length} bytes, expected ${expectedSize}`);
      else {
        for (let row = 0; row < ihdr.height; row += 1) {
          const filterByte = inflated[row * (1 + rowBytes)];
          if (filterByte > 4) {
            found.push(`row ${row} has invalid PNG filter byte ${filterByte}`);
            break;
          }
        }
      }
    } catch (err) {
      found.push(`IDAT failed to inflate: ${err.code || err.message}`);
    }
  }
  return found;
}

// A name ending in "/" is a folder and everything under it. A tracked path on
// neither list stops the export, so a new file is a decision, not an accident.
const SHIPS = [
  'bin/', 'kit/', 'scripts/', 'test/', 'docs/agents/', 'docs/adr/',
  'install.sh', 'VERSION', 'package.json', 'skills-lock.json', '.gitignore',
  'README.md', 'LICENSE', 'CREDITS.md', 'GLOSSARY.md', 'AGENTS.md', 'CLAUDE.md',
  ...DRAWINGS,
];
const STAYS_PRIVATE = ['docs/plans/', 'docs/notes/', 'docs/agents/whole-picture.md', '.nakama.conf'];

const USAGE = `usage: node scripts/export-public.mjs <commit> <target-folder> --name <author> --email <address>
         [--message <text>] [--local-list <file>]

Run it inside the private repo. The target must be a new folder that does not exist yet
(even an empty folder or an earlier export is refused). This is for the first release only.
Use a dedicated local folder and its physical path, with no symlinks in any component.
Close editors and pause other writers until the command exits.
Keep the folder's parents, mounts, private Git administration and Git settings stable.
Leave private scratch alone. Use a temporary directory outside the target.
--email       a GitHub noreply address: <id>+<login>@users.noreply.github.com
--message     default: "Herdr Nakama <VERSION>"
--local-list  names that must not ship, one per line, matched in any case
              (default: .personal-data-local.txt at the root of the private repo)

The scan catches accidents, not disguise. It finds listed names and personal data as
written, or in HTML entities, percent codes or invisible characters. It does not decode
string escapes in code, such as \\x41 or \\u0041. Read the exported folder before you publish it.`;

const PATTERNS_FILE = 'scripts/personal-data-patterns.txt';
const LOCAL_LIST = '.personal-data-local.txt';
const NOREPLY = /^(?:\d+\+)?[a-z\d][a-z\d-]*@users\.noreply\.github\.com$/i;
// The id of every commit this script made, one per line, in the private repo's
// .git folder. An id covers the commit's files, message and parents, so an
// amended export is not on it. Nothing in the target could prove that.
const RECORD = 'nakama-exports';

class Refusal extends Error {}
const refuse = (...lines) => { throw new Refusal(lines.join('\n')); };

const onList = (list, path) => list.some((entry) => (entry.endsWith('/') ? path.startsWith(entry) : path === entry));

export function shipStatus(path) {
  if (onList(STAYS_PRIVATE, path.toLowerCase())) return 'private';
  return onList(SHIPS, path) ? 'ships' : 'unlisted';
}

// The scan reads text, so whatever it cannot read for certain is refused: bytes
// that are not UTF-8, and control characters, which some encodings use to switch
// alphabets. Complete colour codes (ESC [ 1 m) are known, and the scan looks through them,
// as through invisible characters, such as a soft hyphen or an emoji's joiner.
const CONTROL = /\x1b(?!\[[\d;:]*m)|[\0-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f-\x9f]/;
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
// Wider than what CONTROL lets pass: an encoded text may hold other terminal codes.
const COLOUR = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const visible = (text) => text.replace(COLOUR, '').replace(INVISIBLE, '');

function decodeUtf8(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
}

// Why the scan cannot read a text (null when it was not UTF-8), or undefined.
function unreadable(text) {
  if (text === null) return 'not UTF-8 text, so the scan cannot read it';
  const code = text.match(CONTROL)?.[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
  return code && `not plain text: it has the control character U+${code}, so the scan cannot read it`;
}

// A list of rules, one per line. A line end this script does not split at would
// join two rules into one that matches nothing. Some editors start a file with U+FEFF.
const MISREAD = /\r(?!\n)|[\x1b\u2028\u2029]/;

function checkRules(name, bytes) {
  const text = decodeUtf8(bytes)?.replace(/^\ufeff/, '') ?? null;
  const why = unreadable(text);
  if (why) refuse(`${name} is ${why}. Write it as plain UTF-8 text, one name per line.`);
  if (MISREAD.test(text)) refuse(`${name} has an unusual line end. Write it as plain text, one name per line.`);
}

// Links are read in Markdown. The other kinds here are not shown as pages, so they
// hold none. Any other kind is refused until someone decides which of the two it is.
const MARKDOWN = /\.(?:md|markdown)$/i;
const NO_LINKS = new Set(['', '.mjs', '.js', '.ts', '.sh', '.json', '.yml', '.yaml', '.conf', '.manifest', '.txt', '.tsv', '.note']);

// The named character references that stand for ASCII, the ones a path is made of.
const NAMED = {
  Tab: '\t', NewLine: '\n', excl: '!', quot: '"', QUOT: '"', num: '#', dollar: '$', percnt: '%', amp: '&', AMP: '&', apos: "'",
  lpar: '(', rpar: ')', ast: '*', midast: '*', plus: '+', comma: ',', period: '.', sol: '/', colon: ':', semi: ';', lt: '<', LT: '<',
  equals: '=', gt: '>', GT: '>', quest: '?', commat: '@', lsqb: '[', lbrack: '[', bsol: '\\', rsqb: ']', rbrack: ']', Hat: '^',
  lowbar: '_', UnderBar: '_', grave: '`', DiacriticalGrave: '`', fjlig: 'fj', lcub: '{', lbrace: '{', verbar: '|', vert: '|',
  VerticalLine: '|', rcub: '}', rbrace: '}',
};
const REFERENCE = /&#x([\da-f]{1,6});|&#(\d{1,7});|&([a-z][a-z\d]*);|&(?:#[x\d]|(?:amp|lt|gt|quot)(?![=a-z\d]))/gi;
const ESCAPE = /\\([!-/:-@[-`{-~])/;

// One pass, as a renderer does it: what one step gives is not read again. In a
// Markdown link a backslash before punctuation goes too. `unknown` is the first
// reference not in the table, or in a form only some renderers read.
function decode(written, markdown) {
  let unknown;
  const text = written.replace(new RegExp(`${markdown ? `${ESCAPE.source}|` : '()'}${REFERENCE.source}`, 'gi'), (whole, escaped, hex, decimal, name) => {
    if (escaped) return escaped;
    if (hex || decimal) {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    if (name && Object.hasOwn(NAMED, name)) return NAMED[name];
    unknown ??= whole;
    return whole;
  });
  return { text, unknown };
}

// Raw HTML has more ways to carry a link, or to change where one leads, than a
// check could name, and renderers differ on where a tag starts and ends. So this
// reads no HTML. Outside code, Markdown that ships may hold two things in angle
// brackets: a comment alone on its line, and a <placeholder> that carries no
// attribute. A name on this list means something to a browser even so.
const ELEMENTS = new Set(`a abbr acronym address applet area article aside audio b base basefont bdi bdo bgsound big blink blockquote
  body br button canvas caption center cite code col colgroup data datalist dd del details dfn dialog dir div dl dt em embed
  fencedframe fieldset figcaption figure font footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe
  image img input ins isindex kbd keygen label legend li link listing main map mark marquee math menu menuitem meta meter
  multicol nav nextid nobr noembed noframes noscript object ol optgroup option output p param picture plaintext portal pre
  progress q rb rbc rp rt rtc ruby s samp script search section select selectedcontent slot small source spacer span strike
  strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt u ul var video wbr
  xmp`.split(/\s+/));
const COMMENT_LINE = /^[ \t]*<!-- (?:(?!--)[^<>`])* -->[ \t]*$/;
const PLACEHOLDER = /^<([a-z][a-z\d-]*)([^<>="']*)>$/i;
// What follows the name may be an attribute once a space or a slash stands in it.
// It is only text when no reader of Markdown takes it for a tag: a web address, or
// words with a sign that no attribute has. Below a line with nothing on it but a bare
// <placeholder> (after the marks of a quote, a list or a note), up to an empty line,
// Markdown is HTML, where any words are attributes. With other text on its line, a
// placeholder starts no HTML. Nor does one in a heading, which ends with its line.
const MORE = /[\s/]/;
const ONLY_TEXT = /^:[^\s]*$|[,|()…]/;
const EMPTY_LINE = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?=[\r\n])/;
const BARE_LINE = /^(?![ \t]*(?:(?:[>*+-]|\d{1,9}[.)])[ \t]*)*#{1,6}[ \t])(?:[^a-z`<\r\n]*|.*\]:[ \t]*)<[a-z][a-z\d-]*>[^\S\r\n]*[\r\n]/im;
function mayHaveAttribute(rest, before) {
  return MORE.test(rest) && (!ONLY_TEXT.test(rest) || BARE_LINE.test(before.split(EMPTY_LINE).at(-1)));
}

// Code is where a tag is only text, so what counts as code must be certain.
// A block is one fence of backticks with a plain language name, at most three
// spaces in, closed by the same line; no line in it may stand further left, which
// would end the list item it is in and the block with it.
const FENCE = /^( {0,3})(`{3,})([a-z\d-]*)[ \t]*$/i;
// Inline code is one backtick to the next on the same line. In a paragraph (here:
// all lines up to an empty one) with any of these it is read as text instead:
// - a line that starts with a tag, or a note that does: HTML until an empty line
const HTML_START = /^[^a-z`<]*<[a-z]|\]:[ \t]*<[a-z]/im;
// - a link target, a web address or a formula, which may take a backtick for its own
//   (only a space, a tab or a line end stops an address: \s would stop at others)
const TAKES_BACKTICK = /\]:|\$|\]\((?![^()<>"'\s\\`]*\))|(?:[:]\/\/|www\.|mailto:|xmpp:)[^ \t\r\n<]*`/i;
// - a "|" in the code and a table's row of dashes: it ends the cell and the code.
const TABLE = /^[^a-z`\r\n]*-[^a-z`\r\n]*$/im;

// The text with its code crossed out, every other character in its place, and
// what makes it uncertain what is code.
function crossOutCode(text) {
  const problems = [];
  const cross = (code) => code.replace(/[^\r\n]/g, 'x');
  let out = '';
  let paragraph = { raw: '', crossed: '', pipe: false };
  const endParagraph = () => {
    const { raw, crossed, pipe } = paragraph;
    out += (pipe && TABLE.test(raw)) || HTML_START.test(raw) || TAKES_BACKTICK.test(crossed) ? raw : crossed;
    paragraph = { raw: '', crossed: '', pipe: false };
  };
  let fence;
  // GitHub takes a block between "---" lines at the top off before it reads the rest.
  let inHeader = /^\ufeff?---[ \t]*[\r\n]/.test(text);
  let at = 0;
  for (const [whole, line] of text.matchAll(/([^\r\n]*)(?:\r\n?|\n|$)/g)) {
    const problem = (what) => problems.push({ what, at });
    if (at > 0 && /^---[ \t]*$/.test(line)) inHeader = false;
    const opens = line.match(FENCE);
    if (fence) {
      out += cross(whole);
      const [, indent, ticks] = fence.opens;
      // Markdown takes only spaces and tabs for space; trim() takes more, which here only refuses more.
      if (line.startsWith(indent + ticks) && /^[ \t]*$/.test(line.slice((indent + ticks).length))) fence = undefined;
      else if (line.trimStart().startsWith(ticks)) problem('a line in a code block that could end it');
      else if (!/^[ \t]*$/.test(line) && !line.startsWith(indent)) problem('a line in a code block that stands left of its first line');
    } else if (opens) {
      if (inHeader || HTML_START.test(paragraph.raw)) problem('a code block that may not be one. Put an empty line before it');
      endParagraph();
      fence = { opens, at };
      out += cross(whole);
    } else {
      if (/``|~~~/.test(line)) problem('a code block or inline code in a form this check does not read. Use ``` alone on its line, or one backtick');
      else if (line.split('`').length % 2 === 0) problem('an odd number of backticks');
      const crossed = whole.replace(/(\\?)`([^`\r\n]*)`/g, (_, escaped, code) => {
        if (escaped) problem('a backslash before a backtick');
        if (code.includes('|')) paragraph.pipe = true;
        return `${escaped}\`${cross(code)}\``;
      });
      paragraph.raw += whole;
      paragraph.crossed += crossed;
      if (/^[ \t]*$/.test(line)) endParagraph();
    }
    at += whole.length;
  }
  endParagraph();
  if (fence) problems.push({ what: 'a code block with no end', at: fence.at });
  return { text: out, problems };
}

// Reviewed at mattpocock/skills abeeaf95. Strict UTF-8 decoding retains the
// BOM, so hashing the unmodified text here checks every byte of the blob.
// Only the indicated markup rule changes. Link and personal-data scans still run.
function unknownMarkup(source, path) {
  const exact = (file, hash) => path === file && createHash('sha256').update(source).digest('hex') === hash;
  const diagnosis = exact('kit/skills/diagnosing-bugs/SKILL.md', '849198df88cdb65fd0d97236604c1fca7ff2f22d2f705f9724a800d0266b118d');
  const pr = exact('kit/skills/pr/SKILL.md', 'ab63f1cf78647389edcd386c9427c5dfca27ed2836930c24773ffee834c19bcd');
  const { text, problems: found } = crossOutCode(source);
  for (const { index: at } of text.matchAll(/<(?=[a-z!?/])/gi)) {
    if (text.startsWith('<!--', at)) {
      const start = Math.max(text.lastIndexOf('\n', at), text.lastIndexOf('\r', at)) + 1;
      if (!COMMENT_LINE.test(text.slice(start).split(/[\r\n]/, 1)[0])) found.push({ what: 'a comment not written as <!-- text --> alone on one line', at });
      continue;
    }
    const tag = text.slice(at).match(/^<[^<>]*>?/)[0];
    if (diagnosis && (tag === '<changing Y>' || tag === '<changing Z>')) continue;
    const [, name, rest] = tag.match(PLACEHOLDER) ?? [];
    // With no space in it, it may be a web address, which takes a backtick for its
    // own. With a line that has no word before the ">", that may be a quote's mark.
    if (!name || ELEMENTS.has(name.toLowerCase()) || mayHaveAttribute(rest, text.slice(0, at)) || /^[^ \t\r\n]*`[^ \t\r\n]*$/.test(tag) || /[\r\n][^a-z\r\n]*>$/i.test(tag)) {
      found.push({ what: `the tag ${JSON.stringify(tag.slice(0, 60))}. Only a comment or a bare <placeholder> may stand outside code`, at });
    }
  }
  // Some readers other than GitHub's turn {name=value} into an attribute.
  for (const m of text.matchAll(/\{[^{}]*=[^{}]*\}/g)) found.push({ what: 'an attribute in braces', at: m.index });
  // Drawings in a code block and links in a formula, which GitHub renders.
  for (const m of source.matchAll(/(?:```|~~~|:{3})[^\r\n]*?(mermaid|geojson|topojson)/gi)) {
    if (pr && m[1] === 'mermaid') continue;
    found.push({ what: `a ${m[1]} drawing`, at: m.index });
  }
  for (const m of source.matchAll(/\\(?:href|url)/gi)) found.push({ what: `a formula with ${m[0]}`, at: m.index });
  return found;
}

const SCHEMES = new Set(['https:', 'http:', 'mailto:']);

// Every place a Markdown link can stand: <scheme:...>; [[...]]; and what follows
// "](" or "]:", where Markdown allows one line break. The reader asks "could this
// be a link?", never "is this a link here?": it tries every position and skips
// nothing for being in a comment or in code, so no surrounding text can hide one.
function possibleLinks(text) {
  const found = [];
  const add = (at, written, markdown = false) => {
    const { text: link, unknown } = decode(written, markdown);
    found.push({ link, unknown, at });
  };
  // <scheme:word> is left out: a plain word names no path, and docs use it as a placeholder.
  for (const m of text.matchAll(/<([a-z][a-z\d+.-]*:(?![\w-]+>)[^\0- <>]*)>/gi)) add(m.index, m[1]);
  // Decoded first and split after, as a renderer does it.
  for (const m of text.matchAll(/\[(?=\[([^\]\r\n]*))/g)) {
    const { text: decoded, unknown } = decode(m[1], false);
    for (const link of decoded.split('|')) found.push({ link, unknown, at: m.index });
  }
  for (const m of text.matchAll(/\]([(:])[ \t]*(?:(?:\r\n?|\n)[ \t]*)?/g)) {
    const at = m.index + m[0].length;
    const angled = /<((?:\\[^\r\n]|[^<>\\\r\n])*)>/y;
    angled.lastIndex = at;
    let link = angled.exec(text)?.[1];
    if (link === undefined) {
      let end = at;
      for (let depth = 0; end < text.length && text[end] > ' '; end += 1) {
        if (text[end] === '\\' && text[end + 1] > ' ') end += 1;
        else if (text[end] === '(') depth += 1;
        else if (text[end] === ')' && m[1] === '(' && --depth < 0) break;
      }
      link = text.slice(at, end);
    }
    add(at, link, true);
  }
  return found;
}

// A link may run on to a next line that starts with the marks of the quote or
// list it is in. Markdown takes those off first, so it is read both ways.
const CONTAINER = /^[ \t]*(?:(?:>|(?:[-+*]|\d{1,9}[.)])(?![^ \t\r\n]))[ \t]*)+/gm;

// Browsers, servers and Markdown readers differ on these: a backslash, a control
// character, a dot, a slash or a backslash written as a percent code, and a space
// other than a plain one or an invisible character: some drop it, some keep it.
const AMBIGUOUS = /[\\\0-\x1f\x7f-\x9f]|[^\S ]|[\p{Cf}\p{Default_Ignorable_Code_Point}]|%(?:2e|2f|5c|[01][\da-f]|7f)/iu;

// Links are resolved as a browser does it, in a site that is the repo's root.
const SITE = 'https://repo.invalid';

function resolveLink(link, base) {
  // "https:x" is relative in a page served over https, and so is "http:x" over http.
  try { return new URL(link.replace(/^ *http:/i, 'https:'), base); } catch { return null; }
}

function repoPath(url) {
  const path = url.pathname.replace(/(?:%[\da-f]{2})+/gi, (run) => Buffer.from(run.replaceAll('%', ''), 'hex').toString());
  return posix.normalize(path).replace(/^\/+|\/+$/g, '');
}

// Links in a file that point at something the private repo has and the public one
// will not, and anything that may hold a link this cannot read. A link that is
// dead in both repos is left alone: some kit docs link to where the installer
// puts a file.
export function linksThatDoNotShip(path, text, tracked) {
  if (PNG_DRAWINGS.includes(path)) return pngProblems(text).map((what) => `${path}: ${what}`);
  if (SVG_DRAWINGS.includes(path)) return drawingProblems(text).map((what) => `${path}: ${what}`);
  if (!MARKDOWN.test(path)) {
    return NO_LINKS.has(posix.extname(path).toLowerCase()) ? [] : [`${path}: a kind of file the link check in scripts/export-public.mjs does not know`];
  }
  const page = `${SITE}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const found = new Set();
  const add = (reading, at, what) => found.add(`${path}:${reading.slice(0, at).split(/\r\n?|\n/).length}: ${what}`);
  const markup = path === 'README.md' ? withoutReadmeHtml(text) : text;
  for (const { what, at } of unknownMarkup(markup, path)) add(markup, at, `has ${what}`);
  if (path === 'README.md') {
    const html = crossOutCode(text).text;
    for (const match of html.matchAll(/\b(?:src|srcset)="(docs\/images\/[^"]+)"/g)) {
      const to = match[1];
      if (PNG_DRAWINGS.includes(to) && !tracked.includes(to)) add(html, match.index, `links to ${to}, which does not ship`);
    }
  }
  for (const reading of [text, text.replace(CONTAINER, '')]) {
    for (const { link, unknown, at } of possibleLinks(reading)) {
      const url = resolveLink(link, page);
      if (unknown) add(reading, at, `has a link with ${unknown}, which this check cannot read. Write the character itself.`);
      else if (AMBIGUOUS.test(link) || !url || !SCHEMES.has(url.protocol)) add(reading, at, `has the link ${JSON.stringify(link)}, which this check cannot read`);
      else if (url.origin === SITE) {
        const to = repoPath(url);
        const inside = tracked.filter((p) => p === to || p.startsWith(`${to}/`));
        const isPrivate = shipStatus(to) === 'private' || shipStatus(`${to}/`) === 'private';
        const missingPng = PNG_DRAWINGS.includes(to) && !tracked.includes(to);
        if (isPrivate || missingPng || (inside.length > 0 && !inside.some((p) => shipStatus(p) === 'ships'))) add(reading, at, `links to ${to}, which does not ship`);
      }
    }
  }
  return [...found];
}

// Git with the caller's GIT_* variables, replace refs and hooks out of the way.
// No optional locks and no file monitor: either lets a read like `git status`
// write into the target's .git folder, and a refused run must write nothing.
const BASE_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
function tryGit(cwd, args, { input, env } = {}) {
  const temp = scratchScope.getStore().parent();
  const r = spawnSync('git', ['--no-replace-objects', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=', '-c', 'core.autocrlf=false', ...args], {
    cwd, input, env: { ...BASE_ENV, ...env, TMPDIR: temp, TMP: temp, TEMP: temp }, maxBuffer: 1024 ** 3,
  });
  if (r.error) throw r.error;
  return r;
}
function gitBytes(cwd, args, options) {
  const r = tryGit(cwd, args, options);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.toString().trim()}`);
  return r.stdout;
}
const git = (cwd, args, options) => gitBytes(cwd, args, options).toString().trim();
// Git adds one line feed. All other whitespace belongs to the path.
function gitPath(bytes) {
  const path = decodeUtf8(bytes);
  if (!path?.endsWith('\n')) refuse('Cannot read a Git path as UTF-8.');
  return path.slice(0, -1);
}
const revParsePath = (repo, ...args) => gitPath(gitBytes(repo, ['rev-parse', ...args]));
const lines = (text) => text.split('\n').filter(Boolean);

function listTree(repo, tree) {
  const list = decodeUtf8(gitBytes(repo, ['ls-tree', '-r', '-z', '--full-tree', tree]));
  if (list === null) refuse(`${repo} has a file path that is not UTF-8, so the scan cannot read it.`);
  return list.split('\0').filter(Boolean).map((entry) => {
    const [, mode, id, path] = entry.match(/^(\d+) \w+ ([\da-f]+)\t([^]*)$/);
    return { mode, id, path };
  });
}

function readBlobs(repo, entries) {
  const out = gitBytes(repo, ['cat-file', '--batch'], { input: entries.map((e) => `${e.id}\n`).join('') });
  let at = 0;
  return entries.map((e) => {
    const end = out.indexOf('\n', at);
    const header = out.toString('utf8', at, end);
    const size = Number(header.match(/^[\da-f]+ blob (\d+)$/)?.[1] ?? NaN);
    if (Number.isNaN(size)) throw new Error(`cannot read ${e.path}: ${header}`);
    at = end + 1 + size + 1;
    return { ...e, bytes: out.subarray(end + 1, end + 1 + size) };
  });
}

const objectsDir = (repo) => resolve(repo, revParsePath(repo, '--git-path', 'objects'));

// Git unquotes an alternates entry when it starts with a double quote.
function quoteAlternate(path) {
  return `"${path.replace(/[\\"\x00-\x1f\x7f]/g, (ch) => {
    const named = { '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };
    return named[ch] ?? `\\${ch.charCodeAt(0).toString(8).padStart(3, '0')}`;
  })}"`;
}

// Every path under a folder; a folder's own path ends in "/". Links are not followed.
function walk(dir, skip = () => false, prefix = '') {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const path = prefix + entry.name;
    if (skip(path)) return [];
    if (!entry.isDirectory()) return [{ path, regular: entry.isFile() }];
    return [{ path: `${path}/`, regular: true }, ...walk(dir, skip, `${path}/`)];
  });
}

// Scope the physical temp parent to this export, including Git launchers and
// checkouts. Never follow the caller's TMPDIR alias again during cleanup.
const scratchScope = new AsyncLocalStorage();

// Copy a folder's entries with calls that fail if the name exists, so nothing
// already there is replaced, truncated or removed.
function createFrom(from, to, modeOf) {
  for (const { path } of walk(from)) {
    const dest = join(to, path);
    if (path.endsWith('/')) {
      mkdirSync(dest);
      continue;
    }
    const src = join(from, path);
    writeFileSync(dest, readFileSync(src), { flag: 'wx', mode: modeOf(lstatSync(src).mode) });
  }
}

function identity(path, entry = statSync(path, { bigint: true })) {
  if (!entry) throw new Error(`ENOENT: cannot verify identity of ${path}.`);
  return `${entry.dev}:${entry.ino}`;
}

function within(path, ...ancestors) {
  for (let current = realpathSync.native(path); ; current = dirname(current)) {
    if (ancestors.includes(identity(current))) return true;
    if (dirname(current) === current) return false;
  }
}

function scratchFor(binding) {
  const temp = realpathSync.native(resolve(tmpdir()));
  const owner = identity(temp);
  binding.check();
  const active = new Map();
  // Once identity or separation is uncertain, a later matching lookup cannot
  // prove that the original repository is outside our scratch directory.
  let uncertain = false;
  function verify(read) {
    if (uncertain) refuse('Cannot verify scratch separation.');
    uncertain = true;
    const result = read(binding);
    uncertain = false;
    return result;
  }
  function checkParent() {
    binding.check();
    const target = binding.target();
    if (identity(temp) !== owner || (target && within(temp, target))) {
      refuse(`Unsafe temporary directory ${temp}. Use a separate temp directory outside the export target.`);
    }
    // A replacement must not receive later Git writes either.
    for (const [dir, created] of active) {
      if (!lstatSync(dir).isDirectory() || identity(dir) !== created) {
        refuse(`Cannot verify scratch ownership. Inspect ${dir} before retrying.`);
      }
    }
    return temp;
  }
  function parent() {
    return verify(checkParent);
  }
  function create() {
    const dir = mkdtempSync(join(parent(), 'nakama-export-'));
    active.set(dir, null);
    try {
      active.set(dir, verify(() => identity(dir)));
      return dir;
    } catch (err) {
      err.message += `\nInspect retained scratch at ${dir}.`;
      throw err;
    }
  }
  function cleanup(dir) {
    parent();
    verify(() => {
      const target = binding.target();
      if (target && (within(dir, target) || within(binding.root, active.get(dir)))) {
        refuse(`Scratch overlaps the target. Inspect ${dir} before retrying.`);
      }
    });
    active.delete(dir);
    rmSync(dir, { recursive: true, force: true });
  }
  return { parent, create, cleanup, verify };
}

function verifyIdentity(read) {
  return scratchScope.getStore().verify(read);
}

function withScratch(use) {
  const scratch = scratchScope.getStore();
  const dir = scratch.create();
  let failure;
  try {
    return use(dir);
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    try {
      scratch.cleanup(dir);
    } catch (err) {
      const detail = `Scratch cleanup failed. Inspect retained scratch at ${dir}. ${err.message}`;
      if (!failure) throw new Error(detail, { cause: err });
      failure.message += `\n${detail}`;
    }
  }
}

// The files of a commit as git writes them out here. The repo's own attributes may
// change line endings or more, so the stored bytes are not what a clean copy holds.
// This is the checkout `git reset --hard` does, into a folder of its own.
function withCheckout(repo, commit, use) {
  return withScratch(dir => {
    const files = join(dir, 'files');
    mkdirSync(files);
    git(files, ['read-tree', '--reset', '-u', commit], { env: { GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: files, GIT_INDEX_FILE: join(dir, 'index') } });
    return use(files);
  });
}

// An accented letter can be one character or a letter and a mark. A text is scanned
// as written and in both forms: joining a mark to a letter can hide a plain name.
const spellings = (text) => [...new Set([text, text.normalize('NFC'), text.normalize('NFD')])];

// Entities and percent codes, read as what they stand for, so far as that matters
// to a name. Line breaks become spaces, to keep the line numbers.
// Nothing here throws. The tables have no prototype: "constructor" is not in them.
const words = (text, value) => Object.fromEntries(text.split(/\s+/).map((name) => [name, value]));
const ENTITIES = {
  __proto__: null, ...NAMED,
  AElig: 'Æ', aelig: 'æ', OElig: 'Œ', oelig: 'œ', Oslash: 'Ø', oslash: 'ø', ETH: 'Ð', eth: 'ð', THORN: 'Þ', thorn: 'þ', szlig: 'ß', Lstrok: 'Ł', lstrok: 'ł',
  ...words('shy zwj zwnj lrm rlm ZeroWidthSpace NegativeVeryThinSpace NegativeThinSpace NegativeMediumSpace NegativeThickSpace NoBreak ApplyFunction af InvisibleTimes it InvisibleComma ic', ''),
  ...words('nbsp ensp emsp thinsp hairsp ndash mdash hellip lsquo rsquo ldquo rdquo laquo raquo bull middot copy reg trade deg times larr rarr harr', ' '),
};
const ACCENTS = { __proto__: null, grave: '\u0300', acute: '\u0301', circ: '\u0302', tilde: '\u0303', macr: '\u0304', breve: '\u0306', dot: '\u0307', uml: '\u0308', ring: '\u030a', dblac: '\u030b', caron: '\u030c', cedil: '\u0327', ogon: '\u0328' };

// What an entity's name stands for, or undefined. Four signs are named like letters.
function entity(name) {
  if (/^(?:[ost]dot|xcirc)$/.test(name)) return undefined;
  const [, letter, accent] = name.match(/^([a-z])([a-z]+)$/i) ?? [];
  return ENTITIES[name] ?? (ACCENTS[accent] && letter + ACCENTS[accent]);
}

// The names HTML also reads with no semicolon, even with more letters after them.
const LEGACY = `AElig Aacute Acirc Agrave Aring Atilde Auml Ccedil ETH Eacute Ecirc Egrave Euml Iacute Icirc Igrave Iuml Ntilde Oacute Ocirc
  Ograve Oslash Otilde Ouml THORN Uacute Ucirc Ugrave Uuml Yacute aacute acirc aelig agrave aring atilde auml ccedil eacute ecirc egrave eth
  euml iacute icirc igrave iuml ntilde oacute ocirc ograve oslash otilde ouml szlig thorn uacute ucirc ugrave uuml yacute yuml AMP COPY GT LT
  QUOT REG acute amp brvbar cedil cent copy curren deg divide frac12 frac14 frac34 gt iexcl iquest laquo lt macr micro middot nbsp not ordf
  ordm para plusmn pound quot raquo reg sect shy sup1 sup2 sup3 times uml yen`.split(/\s+/).join('|');
const LEGACY_START = new RegExp(`^(${LEGACY})(.*)$`);

// What HTML shows for the numbers 128 to 159: Windows-1252, not control characters.
// The five it leaves open are spaces here.
const WINDOWS = '€ ‚ƒ„…†‡ˆ‰Š‹Œ Ž  ‘’“”•–—˜™š›œ žŸ';

// The legacy names that stand for no letter with an accent, as HTML shows them.
const SIGNS = {
  __proto__: null, acute: '´', brvbar: '¦', cedil: '¸', cent: '¢', copy: '©', COPY: '©', curren: '¤', deg: '°', divide: '÷', frac12: '½', frac14: '¼',
  frac34: '¾', iexcl: '¡', iquest: '¿', laquo: '«', macr: '¯', micro: 'µ', middot: '·', nbsp: '\xa0', not: '¬', ordf: 'ª', ordm: 'º', para: '¶',
  plusmn: '±', pound: '£', raquo: '»', reg: '®', REG: '®', sect: '§', sup1: '¹', sup2: '²', sup3: '³', times: '×', uml: '¨', yen: '¥',
};

// The same "&" or "%" can start a code or be only a sign, and what is taken for a
// code can eat the start of a name. No single reading is right for every text, so
// each text is read in all of these ways, and a finding in one is a finding. A new
// reading is added to them. It never replaces one: that would lose what it found.
//
// Which codes there are: percent codes, entities, or both. An entity with no
// semicolon is read as in a page's text, as in an attribute (where it ends at a
// letter, a digit or "="), for the few most common names only, or not at all.
// None of these ignores case: "&shy" is a soft hyphen, and "&Shy" may start a name.
const PERCENT = '%(?<percent>[\\da-fA-F]{2})';
const REFERENCES = '&#[xX](?<hex>[\\da-fA-F]+);?|&#(?<decimal>\\d+);?|&(?<name>[a-zA-Z][a-zA-Z\\d]*);';
const NO_SEMICOLON = [`|&(?<legacy>${LEGACY})`, `|&(?<legacy>${LEGACY})(?![=a-zA-Z\\d])`, '|&(?<legacy>nbsp|amp|lt|gt|quot|shy)', ''];
const CODES = [PERCENT, ...NO_SEMICOLON.flatMap((more) => [REFERENCES + more, `${PERCENT}|${REFERENCES}${more}`])].map((codes) => new RegExp(codes, 'g'));

// What a code stands for: what HTML shows; the same with each sign as a space; or
// that with 128 to 159 as control characters, which show as nothing, and with a
// name on no table as a space, even if it starts like a legacy one.
const VALUES = [{ html: true, signs: SIGNS }, { html: true, signs: {} }, { html: false, signs: {} }].map(({ html, signs }) => (...match) => {
  const { percent, hex, decimal, name, legacy } = match.at(-1);
  const named = (n) => (Object.hasOwn(signs, n) ? signs[n] : entity(n));
  if (legacy) return named(legacy) ?? ' ';
  if (name) {
    const [, start, rest] = (html && name.match(LEGACY_START)) || [];
    return named(name) ?? (start ? `${named(start) ?? ' '}${rest};` : ' ');
  }
  const code = decimal ? Number(decimal) : parseInt(hex ?? percent, 16);
  if (html && !percent && code >= 128 && code <= 159) return WINDOWS[code - 128];
  return code <= 0x10ffff ? String.fromCodePoint(code).replace(/[\n\v\f\r]/, ' ') : ' ';
});

// A percent code stands for one byte of a character. Both are read: here each run
// of characters that is the UTF-8 form of another becomes that one.
const UTF8_BYTES = /[\xc2-\xdf][\x80-\xbf]|[\xe0-\xef][\x80-\xbf]{2}|[\xf0-\xf4][\x80-\xbf]{3}/g;
const fromBytes = (text) => text.replace(UTF8_BYTES, (run) => decodeUtf8(Buffer.from(run, 'latin1')) ?? run);

// The text as a page or a web address shows it, in each reading. An invisible
// character can split a code, so the text without them is read too. A control
// character shows as nothing.
function decoded(text) {
  const plain = new Set([text, visible(text)].flatMap((t) => [t, ...CODES.flatMap((codes) => VALUES.map((value) => t.replace(codes, value)))]));
  return [...new Set([...plain].flatMap((t) => [t, fromBytes(t)]))]
    .map((t) => visible(t.replace(/[\x85\u2028\u2029]/g, ' ')).replace(/[\0-\x08\x0e-\x1f\x7f-\x9f]/g, ''));
}

// An entity that is on no table here could be a letter, or nothing at all. In or
// beside a word or an address it could hide one, so it is refused.
const IN_WORD = /(?<=([\p{L}\p{M}\p{N}@;])?)&([a-z][a-z\d]*);(?=([\p{L}\p{M}\p{N}@&])?)/giu;
function unknownEntities(text) {
  return [...text.matchAll(IN_WORD)].filter(([, before, name, after]) => (before || after) && entity(name) === undefined)
    .map((m) => ({ name: m[0], at: m.index }));
}

// A name of several words is looked for with all but letters and digits gone from
// it and from the text, so nothing that stands between the words can hide it.
const NOT_WORD = /[^\p{L}\p{M}\p{N}]+/gu;

function nameRule(name) {
  const words = name.split(NOT_WORD).filter(Boolean);
  return words.length > 1
    ? { squeeze: true, pattern: new RegExp(words.join(''), 'giu') }
    : { squeeze: false, pattern: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi') };
}

// The number of each line of `text` on which the rule matches.
function matchingLines(text, { squeeze, pattern }) {
  const parts = text.split('\n').map((line) => (squeeze ? line.replace(NOT_WORD, '') : `${line}\n`));
  let line = 0;
  let end = parts[0].length;
  return [...parts.join('').matchAll(pattern)].map(({ index }) => {
    while (index >= end) end += parts[++line].length;
    return line + 1;
  });
}

function scanForms(text) {
  return [...new Set([text, visible(text), ...decoded(text)].flatMap(spellings))];
}

function scan(files, { name, email, message }, localRules, commit, work) {
  // The rules come from the commit too, so an edit in the working tree cannot weaken them.
  const rulesFile = join(work, 'patterns.txt');
  const rules = files.find((f) => f.path === PATTERNS_FILE)?.bytes ?? Buffer.alloc(0);
  checkRules(PATTERNS_FILE, rules);
  writeFileSync(rulesFile, rules);
  const generic = loadPatterns(rulesFile);
  if (generic.length === 0) refuse(`${PATTERNS_FILE} is missing or empty in ${commit}.`);

  // The scanner reads files, so each text goes into one, with a label to report.
  const dir = join(work, 'scan');
  mkdirSync(dir);
  const findings = [];
  const check = (texts, patterns) => {
    for (const [label, text] of texts) {
      const shown = visible(text);
      for (const { name, at } of unknownEntities(shown)) findings.push(`${label(shown.slice(0, at).split('\n').length)}: has the entity ${name}, which the scan cannot read. Write the character itself.`);
    }
    // The scanner reads line by line, which is right for the patterns only.
    const forms = texts.flatMap(([label, text]) => scanForms(text).map((form) => [label, form]));
    const labels = new Map(forms.map(([label, text], i) => {
      const file = join(dir, String(i));
      writeFileSync(file, text);
      return [file, label];
    }));
    for (const { file, line, rule } of scanFiles([...labels.keys()], { patterns })) findings.push(`${labels.get(file)(line)}: matches the pattern ${rule}`);
    for (const [label, form] of forms) {
      for (const n of localRules.flatMap((rule) => matchingLines(form, rule))) findings.push(`${label(n)}: matches a name on the local list`);
    }
  };
  check([
    ...files.filter((f) => !PNG_DRAWINGS.includes(f.path)).map((f) => [(n) => `${f.path}:${n}`, f.text]),
    ...files.map((f) => [() => `file path ${f.path}`, f.path]),
    [(n) => `commit message, line ${n}`, message],
    [() => 'author name', name],
  ], generic);
  // The noreply address is an address by design: only the local list applies.
  check([[() => 'author address', email]], []);
  return [...new Set(findings)];
}

function pathState(path, entry = lstatSync(path, { bigint: true, throwIfNoEntry: false })) {
  if (!entry) return null;
  return [entry.dev, entry.ino, entry.mode, entry.size, entry.ctimeNs, entry.mtimeNs].join(':');
}

// Record reads and appends follow links. Pin both the entry and the file
// behind it, including bytes that do not affect membership in the history.
function bindRecord(path) {
  function observe() {
    const entry = pathState(path);
    const parent = realpathSync.native(dirname(path));
    const destination = entry === null ? join(parent, RECORD) : realpathSync.native(path);
    if (verifyIdentity(binding => binding.target() && within(dirname(destination), binding.target()))) {
      refuse(`Export record ${path} is inside the target.`);
    }
    if (entry === null) return { entry, destination };
    const file = lstatSync(destination, { bigint: true });
    if (!file.isFile() || file.nlink !== 1n) refuse(`Export record ${path} needs a regular file with a single hard link.`);
    return { entry, destination, state: pathState(destination, file), bytes: readFileSync(destination) };
  }
  function read() {
    try {
      return observe();
    } catch (err) {
      if (err instanceof Refusal) throw err;
      refuse(`Cannot verify export record ${path}: ${err.message}`);
    }
  }
  const start = read();
  function check() {
    if (!isDeepStrictEqual(start, read())) refuse(`Export record ${path} changed during export.`);
    return start.destination;
  }
  return { path, check };
}

// Inspect the request before normalizing it. Even a symlink followed by
// ".." would otherwise disappear before the physical-path check.
function bindTarget(cwd, request) {
  let raw = isAbsolute(request) ? sep : cwd;
  for (const part of request.split(sep)) {
    if (!part || part === '.') continue;
    raw = join(raw, part);
    if (lstatSync(raw, { throwIfNoEntry: false })?.isSymbolicLink()) {
      refuse(`${raw} is a symlink. Use the physical path to the target, including its parent folders.`);
    }
  }
  if (lstatSync(raw, { throwIfNoEntry: false })) {
    refuse(`${raw} already exists. For the first release, export into a new folder that does not exist yet.`);
  }
  const parentRequest = dirname(raw);
  const parentStat = lstatSync(parentRequest, { throwIfNoEntry: false });
  if (!parentStat || !parentStat.isDirectory()) {
    refuse(`${parentRequest} is not a folder.`);
  }
  const parentDir = realpathSync.native(parentRequest);
  if (parentDir !== parentRequest) {
    refuse(`${parentRequest} contains a symlink. Use the physical path to the target, including its parent folders.`);
  }
  const parentId = identity(parentDir, parentStat);
  const root = join(parentDir, basename(raw));
  let createdId = null;

  function checkParent(entry) {
    if (identity(parentDir, entry) !== parentId || realpathSync.native(parentDir) !== parentDir) {
      refuse(`${parentDir} moved during export. Cannot verify the target parent.`);
    }
    return parentId;
  }
  function check(entry) {
    checkParent();
    if (createdId === null) return parentId;
    if (identity(root, entry) !== createdId || realpathSync.native(root) !== root) {
      refuse(`${root} moved during export. Cannot verify its HEAD or contents.`);
    }
    return createdId;
  }
  function create(made) {
    checkParent();
    try {
      mkdirSync(root);
    } catch (err) {
      if (err.code === 'EEXIST') {
        refuse(`${root} already exists. For the first release, export into a new folder that does not exist yet.`);
      }
      throw err;
    }
    // The folder is on disk: any failure from here is a partial publication.
    made();
    createdId = verifyIdentity(() => identity(root));
    return createdId;
  }
  return { root, target: () => createdId, create, check, checkParent };
}

// A failure can come after HEAD moved. Read it in the same pinned repository
// while the scratch and target checks are still in scope.
function publicationState(target, { intended, directory, env, advanced }) {
  const unknown = 'Cannot verify HEAD.';
  const gitDir = env.GIT_DIR;
  try {
    scratchScope.getStore().parent();
    if (!directory) {
      if (advanced) return `HEAD advanced to ${advanced}.`;
      return lstatSync(gitDir, { throwIfNoEntry: false }) ? unknown : 'HEAD unchanged (unborn).';
    }
    const pinned = () => lstatSync(gitDir).isDirectory() && identity(gitDir) === directory;
    if (!pinned()) return advanced ? `HEAD advanced to ${advanced}. ${unknown}` : unknown;
    const head = tryGit(target, ['rev-parse', '--verify', '-q', 'HEAD'], { env });
    scratchScope.getStore().parent();
    if (!pinned()) return advanced ? `HEAD advanced to ${advanced}. ${unknown}` : unknown;
    if (head.status === 1) return advanced ? `HEAD advanced to ${advanced}. ${unknown}` : 'HEAD unchanged (unborn).';
    const tip = head.stdout.toString().trim();
    if (head.status !== 0 || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip)) {
      return advanced ? `HEAD advanced to ${advanced}. ${unknown}` : unknown;
    }
    if (tip === intended) return `HEAD advanced to ${tip}.`;
    return `HEAD now points to ${tip}.`;
  } catch (err) {
    if (advanced) return `HEAD advanced to ${advanced}. ${unknown} ${err.message}`;
    return `${unknown} ${err.message}`;
  }
}

export function exportPublic(options) {
  const binding = bindTarget(options.cwd, options.target);
  return scratchScope.run(scratchFor(binding), () => {
    const publication = {};
    try {
      return buildExport(options, binding, publication);
    } catch (err) {
      if (!publication.record && !publication.created) throw err;
      const state = publication.state ?? publicationState(binding.root, publication);
      const recordNote = publication.record ? ` and ${publication.record}` : '';
      throw new Error(`Partial publication: ${err.message}\n${state} Inspect ${binding.root}${recordNote} before retrying.`, { cause: err });
    }
  });
}

function buildExport({ cwd, commit: ref, name, email, message, localList }, binding, publication) {
  if (!NOREPLY.test(email)) refuse('The author address is not a GitHub noreply address (<id>+<login>@users.noreply.github.com).');
  const source = revParsePath(cwd, '--show-toplevel');
  const listFile = localList ? resolve(cwd, localList) : join(source, LOCAL_LIST);
  if (existsSync(listFile)) checkRules(`The local list ${listFile}`, readFileSync(listFile));
  const localNames = loadExactStrings(listFile).map(visible).filter(Boolean);
  if (localNames.length === 0) refuse(`The local list ${listFile} is missing or empty. Without it, names pass the scan.`);

  const found = tryGit(source, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (ref.startsWith('-') || found.status !== 0) refuse(`${ref} is not a commit in ${source}.`);
  const commit = found.stdout.toString().trim();
  const target = binding.root;
  const record = bindRecord(resolve(source, revParsePath(source, '--git-common-dir'), RECORD));
  const localRules = localNames.flatMap(spellings).map(nameRule);
  const gitDir = join(target, '.git');
  const envTarget = { GIT_DIR: gitDir, GIT_WORK_TREE: target };

  const tracked = listTree(source, commit);
  const problems = [];
  for (const { mode, path } of tracked) {
    // Check every tracked basename before exclusions and extension checks.
    if (/^\.env(?:\.|$)/i.test(posix.basename(path))) {
      problems.push(`${path}: tracked environment file`);
      continue;
    }
    const status = shipStatus(path);
    if (status === 'unlisted') problems.push(`${path}: on neither list in scripts/export-public.mjs. Add it to one.`);
    if (status === 'ships' && !mode.startsWith('100')) problems.push(`${path}: not a regular file (mode ${mode})`);
  }
  if (problems.length > 0) refuse(...problems);

  return withScratch(work => {
    const stage = join(work, 'stage.git');
    git(work, ['init', '-q', '--bare', '--template=', stage]);
    mkdirSync(join(stage, 'objects/info'), { recursive: true });
    const alternates = join(stage, 'objects/info/alternates');
    writeFileSync(alternates, `${quoteAlternate(objectsDir(source))}\n`);

    const shipped = tracked.filter((e) => shipStatus(e.path) === 'ships');
    git(stage, ['update-index', '-z', '--index-info'], { input: shipped.map((e) => `${e.mode} ${e.id}\t${e.path}\0`).join('') });
    const tree = git(stage, ['write-tree']);

    // From here on, only what the new tree holds is read.
    const files = readBlobs(stage, listTree(stage, tree)).map((f) => ({
      ...f,
      text: PNG_DRAWINGS.includes(f.path) ? null : decodeUtf8(f.bytes),
    }));
    if (message === undefined) {
      const version = files.find((f) => f.path === 'VERSION')?.bytes.toString().trim();
      if (!version) refuse('The commit has no VERSION file to name the release. Pass --message.');
      message = `Herdr Nakama ${version}`;
    }
    message = `${message.trim()}\n`;

    const paths = tracked.map((e) => e.path);
    // First of all: the checks after this one trust the text.
    for (const [what, text] of [...files.filter((f) => !PNG_DRAWINGS.includes(f.path)).map((f) => [f.path, f.text]), ...files.map((f) => [`file path ${JSON.stringify(f.path)}`, f.path]), ['commit message', message], ['author name', name]]) {
      const why = unreadable(text);
      if (why) problems.push(`${what}: ${why}`);
    }
    if (problems.length > 0) refuse(...problems);
    problems.push(
      ...scan(files, { name, email, message }, localRules, commit, work),
      ...files.flatMap((f) => linksThatDoNotShip(f.path, PNG_DRAWINGS.includes(f.path) ? f.bytes : f.text, paths)),
    );
    if (problems.length > 0) refuse(...problems);

    // UTC, so the commit does not show the author's time zone.
    const date = `${Math.floor(Date.now() / 1000)} +0000`;
    const env = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((who) => [
      [`GIT_${who}_NAME`, name], [`GIT_${who}_EMAIL`, email], [`GIT_${who}_DATE`, date],
    ]));
    const made = git(stage, ['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', tree], { input: message, env });
    // Git tidies names, and may add headers. What was scanned must be what is written.
    const who = `${name} <${email}> ${date}`;
    const expected = `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\n${message}`;
    if (gitBytes(stage, ['cat-file', 'commit', made]).toString() !== expected) refuse('Git changed the author or the message. Use a plain author name.');

    const pack = gitBytes(stage, ['pack-objects', '--revs', '--stdout', '-q'], { input: `${made}\n` });
    // Validate the exact public pack in private scratch before creating the
    // target folder or appending to the export record.
    const isolated = join(work, 'receipt.git');
    git(work, ['init', '-q', '--bare', '--template=', isolated]);
    git(isolated, ['index-pack', '--stdin'], { input: pack });

    // Git writes only here, in scratch: the new folder gets exclusive creates.
    const built = join(work, 'built');
    mkdirSync(built);
    git(built, ['init', '-q', '--template='], { env: { GIT_DEFAULT_REF_FORMAT: 'files' } });
    git(built, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    git(built, ['config', '--replace-all', 'core.logAllRefUpdates', 'false']);
    git(built, ['unpack-objects', '-q'], { input: pack });
    git(built, ['read-tree', made]);

    return withCheckout(built, made, (clean) => {
      verifyIdentity(() => binding.checkParent());
      record.check();
      binding.create(() => Object.assign(publication, { created: true, record: record.path, intended: made, env: envTarget }));

      try {
        const destination = record.check();
        appendFileSync(destination, `${made}\n`);

        mkdirSync(gitDir);
        const directory = identity(gitDir);
        publication.directory = directory;
        // Names are read in order, so HEAD is created first.
        createFrom(join(built, '.git'), gitDir, (mode) => mode & 0o777);
        createFrom(clean, target, (mode) => ((mode & 0o100) !== 0 ? 0o755 : 0o644));
        // Last: until this exists, the new repository has no commit.
        writeFileSync(join(gitDir, 'refs/heads/main'), `${made}\n`, { flag: 'wx' });
        publication.advanced = made;

        verifyIdentity(() => binding.check());
        if (!lstatSync(gitDir).isDirectory() || identity(gitDir) !== directory) refuse(`${gitDir} changed during publication.`);
        publication.state = publicationState(target, publication);
        return { source: commit, made, count: files.length };
      } catch (err) {
        publication.state = publicationState(target, publication);
        throw err;
      }
    });
  });
}

function main() {
  let args;
  try {
    args = parseArgs({
      allowPositionals: true,
      options: {
        name: { type: 'string' }, email: { type: 'string' }, message: { type: 'string' },
        'local-list': { type: 'string' }, help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (err) {
    console.error(`${err.message}\n\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals: [commit, target, ...rest] } = args;
  if (v.help) { console.log(USAGE); return 0; }
  if (!commit || !target || rest.length > 0 || !v.name || v.email === undefined) { console.error(USAGE); return 2; }
  try {
    const r = exportPublic({ cwd: process.cwd(), commit, target, name: v.name, email: v.email, message: v.message, localList: v['local-list'] });
    console.log(`Exported ${r.source} to ${target}: commit ${r.made}, ${r.count} files, no parent. Nothing was pushed.`);
    return 0;
  } catch (err) {
    console.error(err instanceof Refusal ? `Refused, nothing written:\n${err.message}` : `Failed: ${err.message}`);
    return 1;
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main();

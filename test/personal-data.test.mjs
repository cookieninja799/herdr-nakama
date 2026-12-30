import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import './helpers/scratch-repo.mjs'; // clears the caller's GIT_* variables
import { scanFiles, scanRepo, loadPatterns, loadExactStrings } from '../scripts/personal-data.mjs';
import { PNG_DRAWINGS, pngProblems } from '../scripts/export-public.mjs';

const REPO_ROOT = join(import.meta.dirname, '..');
const PATTERNS_FILE = join(REPO_ROOT, 'scripts', 'personal-data-patterns.txt');
const LOCAL_FILE_NAME = '.personal-data-local.txt';

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'nakama-pd-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// An allowance reading ("a percentage left") in the kit is a note from someone's own account.
// Plans and fixtures hold such text as normal, so this is no line in the shared patterns file.
// The whole text is read, not each line, so a reading that wraps is found too.
const ALLOWANCE = /\d\s*%\s*(?:left|used|remaining)\b/gi;

function allowanceReadings(root) {
  return readdirSync(join(root, 'kit'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .flatMap((e) => {
      const file = join(e.parentPath, e.name);
      return [...readFileSync(file, 'utf8').matchAll(ALLOWANCE)].map(([match]) => ({ file, match }));
    });
}

// Machine names and the like stand only on the local list, which a public clone has not got.
function checkRepo(t, root, localFile) {
  if (loadExactStrings(localFile).length === 0) {
    t.diagnostic(`personal-data check: no names in ${LOCAL_FILE_NAME}, so names were not checked`);
  }
  // A named drawing that passes the byte check holds compressed pixels, not text,
  // and compressed bytes match patterns by chance.
  const pixels = new Set(PNG_DRAWINGS.map((path) => join(root, path)));
  const found = scanRepo(root, { patternsFile: PATTERNS_FILE, localFile })
    .filter(({ file }) => !(pixels.has(file) && lstatSync(file).isFile() && pngProblems(readFileSync(file)).length === 0));
  assert.deepEqual(found, []);
}

describe('personal-data check', () => {
  function flaggedLines(lines, name = 'sample.txt') {
    return withTempDir((dir) => {
      const file = join(dir, name);
      writeFileSync(file, lines.join('\n'));
      return scanFiles([file], { patterns: loadPatterns(PATTERNS_FILE) }).map(({ line }) => line);
    });
  }

  function checkLocations(lines) {
    assert.deepEqual(flaggedLines(lines), lines.map((_, i) => i + 1));
  }

  const pair = ':'.repeat(2);
  const fullAddress = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
  const joinedClocks = ['11:22:33.001', '12:34:56', '12:34:56', '12:34:56'].join(':');
  for (const [name, path, text, line] of [
    ['tab-separated pair', 'kit/row.tsv', `example\t${pair}\tactive`, 1],
    ['Markdown pair', 'kit/bind.md', `Bind address \`${pair}\``, 1],
    ['leading peer', 'kit/a.txt', `peers=${pair}:${fullAddress}`, 1],
    ['trailing peer', 'kit/b.txt', `peers=${fullAddress}:${pair}`, 1],
    ['fenced call', 'kit/code.md', ['```cpp', `ns${pair}run();`, '```'].join('\n'), 2],
    ['extensionless function', 'kit/helpers', `ns${pair}run() { :; }`, 1],
    ['joined fractional clocks', 'kit/log.txt', joinedClocks, 1],
  ]) {
    it(`shared rule locates ${name}`, () => {
      assert.deepEqual(flaggedLines(text.split('\n'), path.split('/').pop()), [line]);
    });
  }

  it('shared rule matches inside longer runs with ASCII groups only', () => {
    const fragment = ['A', 'bC', '123', 'FfFf', '0', 'e', 'D'].join(':');
    const mixed = ['2001', 'DB8', '1', '2', '3', '4', [192, 0, 2, 7].join('.')].join(':');
    assert.deepEqual(flaggedLines([
      fragment, `prefixFFFF${fragment}suffix`, mixed, `:${fullAddress}:`, '"a' + pair + 'b"',
      fragment.replace('FfFf', 'fffff'), fragment.replace('bC', 'Ｇ'), '：：',
    ]), [1, 2, 3, 3, 4, 5]);
  });

  for (const [name, text] of [
    ['day-end log', `2016-12-31T24:00:00:${fullAddress}`],
    ['JSON property', JSON.stringify({ ipv6_address: pair })],
    ['DNS record', `example. IN AAAA ${pair}`],
    ['compact field', `ipv6:${pair}`],
  ]) {
    it(`reports the IPv6 line in a ${name}`, () => checkLocations([text]));
  }

  it('flags IPv6 lines across adjacent field shapes', () => {
    const samples = [];
    const addresses = [fullAddress];
    for (let n = 0; n <= 5; n++) {
      addresses.push(['2001', 'db8', '', Array.from({ length: n }, (_, i) => i + 1).join(':')].join(':'));
    }
    for (const field of ['2016-12-31T23:00:00', '2016-12-31T24:00:00', '2016-12-31T24:00:00+01:00',
      '2016-12-31T24:00:00.000', '24:00:00', '12:34', '23:59:60', 'deadbeef']) {
      for (const ip of addresses) samples.push(`${field}:${ip}`, `${ip}:${field}`);
    }
    const bracketed = [addresses[2], '12', '34', '56'].join(':');
    const tail = [192, 0, 2, 1].join('.');
    const mixed = ['2001', 'db8', '', tail].join(':');
    checkLocations([...samples, `[${bracketed}]:443`]);
    withTempDir((dir) => {
      const file = join(dir, 'mixed.txt');
      writeFileSync(file, `[${mixed}]\n${mixed}`);
      const hits = scanFiles([file], { patterns: loadPatterns(PATTERNS_FILE) });
      assert.deepEqual(hits.map(({ line }) => line), [1, 1, 2, 2]);
      assert.deepEqual(hits.filter(({ match }) => match === tail).map(({ line }) => line), [1, 2]);
    });
  });

  it('flags standalone values across unrelated keys and records', () => {
    checkLocations([pair, `@ 3600 IN AAAA ${pair} ; note`, JSON.stringify({ listen: pair }),
      `sink = "${pair}"`, `addr: ${pair}`, `ipv6_address=${pair} # bind`,
      `[${pair}, other]`, `${pair}%zone`, `"${pair}"`, `other:${pair}`]);
  });

  it('keeps short clocks and hashes clear but blocks ambiguous lines', () => {
    const controls = ['2016-12-31T24:00:00', '24:00:00', '2016-12-31T24:00:00+01:00',
      '2016-12-31T24:00:00.000Z', '23:59:60', '2016-12-31T23:59:60', '12:34:56', '7:08:09', '12:34',
      '12:34:56:23:59:59', '2026-12-28T12:34:56Z', '-05:30', '2026-12-29',
      '0123456789abcdef'.repeat(4), 'deadbeef'.repeat(5), Array(6).fill('ab').join(':')];
    const blocked = [['12:34:56', '23:59:59', '07:08:09'].join(':'), ...[16, 32].map((n) => Array(n).fill('ab').join(':')),
      `${fullAddress}:abcd`, `${fullAddress}:6`, `bare ${pair} scope`, `std${pair}vector, Foo${pair}bar, ${pair} and obj${pair}add()`,
      `Markdown \`${pair}\` mention`];
    assert.deepEqual(flaggedLines(controls), []);
    checkLocations(blocked);
    checkLocations([...controls, ...blocked].map((s) => `${s} ${fullAddress}`));
  });

  it('retains a candidate even when the rest of the field is not a clock or address', () => {
    assert.deepEqual(flaggedLines([
      `abc:def:${fullAddress}`, `${fullAddress}:abc:def`, `a:b:c:${fullAddress}:d:e:f`,
    ]), [1, 2, 3]);
  });

  it('flags pairs next to punctuation', () => {
    checkLocations([`?${pair}`, `addr: ${pair} more`, `[ ${pair} ]`]);
  });

  it('finds an IPv4 address after an underscore in text', () => {
    assert.deepEqual(flaggedLines([`log_${[192, 0, 2, 42].join('.')}.txt`]), [1]);
  });

  it('finds full and compressed IPv6 addresses and code but passes times and hashes', () => {
    const prefix = ['2001', 'db8'];
    assert.deepEqual(flaggedLines([
      [...prefix, 'abcd', '0', '1', '2', '3', '4'].join(':'),
      `[${[...prefix, '', '1'].join(':')}]:443`,
      [...prefix, '', ''].join(':'),
      [...prefix, '1', '2', '', '3', '4', '5'].join(':'),
      [...prefix, '1', '2', '', '3', '4', '5', '6'].join(':'),
      '12:34:56 and 2026-12-28T12:34:56Z',
      '0123456789abcdef'.repeat(4),
      `std${pair}vector, Foo${pair}bar, ${pair} and obj${pair}add()`,
    ]), [1, 2, 3, 4, 5, 8]);
  });

  const call = ['abc', 'def();'].join(pair);
  it('flags simple C++ calls and other scopes while passing times and hashes', () => {
    assert.deepEqual(flaggedLines([call, `std${pair}vector<int> v;`, pair, '12:34:56', 'deadbeef'.repeat(5)], 'sample.cpp'), [1, 2, 3]);
  });

  it('keeps address-shaped text in strings and comments, even on identical lines', () => {
    assert.deepEqual(flaggedLines([
      call, 'auto s = R"tag(', call, ')tag";', '/*', call, '*/', call,
      `// ${call}`, `auto t = "${call}";`,
    ], 'sample.cpp'), [1, 3, 6, 8, 9, 10]);
  });

  it('blocks ambiguous calls in prose and ambiguous addresses in code', () => {
    assert.deepEqual(flaggedLines([call]), [1]);
    assert.deepEqual(flaggedLines([['abc', 'def'].join(pair), ['2001', 'db8', '', '1'].join(':')], 'sample.cpp'), [1, 2]);
  });

  it('flags fingerprints and overlong forms but passes hardware addresses, times and hashes', () => {
    const values = [
      ['aa', 'bb', 'cc', 'dd', 'ee', 'ff'].join(':'),
      Array(32).fill('ab').join(':'),
      ['2001', 'db8', '1', '2', '3', '4', '5', '6', '7'].join(':'),
      ['2001', 'db8', '1', '2', '', '3', '4', '5', '6'].join(':'),
      '12:34:56', 'abcdef01'.repeat(8),
    ];
    assert.deepEqual(flaggedLines(values.flatMap((value) => [`ip:${value}`, `${value}: message`])), [3, 4, 5, 6, 7, 8]);
  });

  for (const [kind, open, close] of [
    ['comment', "/* don't", '*/'],
    ['raw string', `auto s = R"tag(don't`, ')tag";'],
  ]) {
    it(`finds text in a ${kind} after a C++ digit separator`, () => {
      assert.deepEqual(flaggedLines([`int n = 1'000; ${open}`, call, close], 'sample.cpp'), [2]);
    });
  }

  it('keeps comment boundaries after binary, hex and exponent digit separators', () => {
    for (const literal of ["0b1'000", "0xab'cd", "1e0'01"]) {
      assert.deepEqual(flaggedLines([`auto n = ${literal}; /* don't`, call, '*/', call], 'sample.cpp'), [2, 4], literal);
    }
  });

  for (const [kind, statement] of [
    ['arguments', call.replace('()', '(x, 42)')],
    ['trailing comment', `${call} // call`],
    ['global scope', ['', 'add();'].join(pair)],
  ]) {
    it(`flags a C++ call with ${kind} and identical private text`, () => {
      assert.deepEqual(flaggedLines([
        statement, '/*', statement, '*/', 'auto s = R"(', statement, ')";', statement,
      ], 'sample.cpp'), [1, 3, 6, 8]);
      assert.deepEqual(flaggedLines([statement]), [1]);
    });
  }

  it('guards a second address inside a trailing comment and numeric scope lookalikes', () => {
    const ip = ['2001', 'db8', '', '1'].join(':');
    assert.deepEqual(flaggedLines([`${call} // ${ip}`, `${ip}();`, `// ${call}`], 'sample.cpp'), [1, 2, 3]);
  });

  const short = ['2001', 'db8', '', '1'].join(':');
  it('flags IPv6 fields beside log words and extra groups', () => {
    const addresses = [
      short, ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':'),
      [short, '2', '3', '4', '5'].join(':'), ['2001', 'db8', '1', '2', '3', '4', '5', '', ''].join(':'),
    ];
    for (const ip of addresses) {
      for (const word of ['failed', 'error', 'connected', 'fg', '0g', 'z', '', ' message']) {
        assert.deepEqual(flaggedLines([`${ip}:${word}`, `12:34:56 addr:${ip}:${word}`]), [1, 2], word);
      }
    }
    assert.deepEqual(flaggedLines([`${addresses[1]}:abcd`, `${addresses[2]}:abcd`]), [1, 2]);
  });

  it('reports IPv6 lines beside dates, clocks, zones and complete addresses', () => {
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const addresses = [full];
    for (let n = 0; n <= 5; n++) {
      addresses.push(['2001', 'db8', '', Array.from({ length: n }, (_, i) => i + 1).join(':')].join(':'));
    }
    const iso = '2026-12-29T12:34:56';
    const samples = [];
    for (const ip of addresses) {
      for (const stamp of [iso, `${iso}+01:00`, `${iso}.123Z`, '12:34:56', '2026-12-29', '-05:30']) {
        samples.push(`${stamp}:${ip}`, `${ip}:${stamp}`);
      }
      samples.push(`${iso} ${ip}`, `${ip}:${full}`, `${full}:${ip}`);
    }
    const internal = ['2001', 'db8', '12', '34', '56', '0', '1', '2'].join(':');
    checkLocations([...samples, internal, `${full}:${full}:${full}`]);
  });

  it('keeps clock-shaped address groups when only the opposite edge is a timestamp', () => {
    const last = ['2001', 'db8', '0', '1', '2', '12', '34', '56'].join(':');
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    assert.deepEqual(flaggedLines([
      `2026-12-29T12:34:56:${last}`,
      `${full}:12:34:56:${full}`,
      `12:34:56:${full}:12:34:56`,
    ]), [1, 2, 3]);
  });

  it('finds IPv6 beside repeated clocks and overlapping UTC clock fields', () => {
    const full = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const tail = ['2001', 'db8', '0', '1', '2', '3', '12', '34'].join(':');
    const clocks = ['12:34:56', '23:59:59'].join(':');
    assert.deepEqual(flaggedLines([
      `${clocks}:${full}`, `${tail}:07:08:09Z`, `7:08:09:${full}`,
      `${full}:7:08:09`, `${clocks}:${full}:${clocks}`, `${clocks}:01:02:03:${full}`,
      clocks, '7:08:09',
    ]), [1, 2, 3, 4, 5, 6]);
  });

  it('finds IPv6 on either side of a leap-second timestamp', () => {
    const ip = ['2001', 'db8', '0', '1', '2', '3', '4', '5'].join(':');
    const stamp = '2016-12-31T23:59:60';
    assert.deepEqual(flaggedLines([`${stamp}:${ip}`, `${ip}:${stamp}`, `23:59:60:${ip}`]), [1, 2, 3]);
  });

  it('finds an unspecified address labeled as IPv6 in assignments and JSON', () => {
    const address = pair;
    assert.deepEqual(flaggedLines([
      `ipv6=${address}`, JSON.stringify({ ipv6: address }), `IPv6 = "${address}"`, `{ "IPv6" : "${address}" }`,
    ]), [1, 2, 3, 4]);
  });

  it('passes a leap second but flags scope in prose and source', () => {
    assert.deepEqual(flaggedLines(['2016-12-31T23:59:60', '23:59:60', `bare ${pair} scope`, `std${pair}vector`]), [3, 4]);
    assert.deepEqual(flaggedLines([call, globalCall], 'sample.cpp'), [1, 2]);
  });

  it('recognizes an unspecified IPv6 route by its prefix length', () => {
    const route = (n) => ['route=', pair, '/', n].join('');
    assert.deepEqual(flaggedLines([route(0), route(64), route(128), `bare ${pair} scope`]), [1, 2, 3, 4]);
  });

  it('finds a bracketed unspecified address and bare scope in prose', () => {
    const framed = ['[', pair, ']'].join('');
    assert.deepEqual(flaggedLines([`bare ${pair} scope`, framed, `${framed}:443`]), [1, 2, 3]);
  });

  it('flags long byte-pair fingerprints', () => {
    assert.deepEqual(flaggedLines([16, 32].map((size) => Array(size).fill('ab').join(':'))), [1, 2]);
  });

  it('flags an RGB pair with or without a nearby IPv6 field', () => {
    const rgb = ['38', '2', '', '1', '2', '3m'].join(':');
    for (const esc of ['\x1b', '\\x1b']) {
      assert.deepEqual(flaggedLines([`${esc}[${rgb}`, `${esc}[${rgb} ${short}:0g`, `${esc}[${short}:failed`]), [1, 2, 3]);
    }
  });

  it('guards pattern opt-out and later addresses after ordinary calls', () => {
    withTempDir((dir) => {
      const file = join(dir, 'sample.cpp');
      writeFileSync(file, `std${pair}vector(); // ${short}`);
      assert.deepEqual(scanFiles([file]), []);
      assert.deepEqual(scanFiles([file], { patterns: loadPatterns(PATTERNS_FILE) }).map((f) => f.line), [1]);
    });
  });

  const globalCall = ['', 'add();'].join(pair);
  for (const statement of [call.replace('()', '(-1)'), call.replace('()', "(1'000)"), `my_${call}`]) {
    it(`flags a standalone C++ call in every context — ${statement}`, () => {
      assert.deepEqual(flaggedLines([statement]), [1]);
      for (const eol of ['\r', '\n', '\r\n']) {
        const source = [statement, '// note', '/*', statement, '*/', '// note', 'auto s = R"(', statement, ')";', statement];
        assert.deepEqual(flaggedLines([source.join(eol)], 'sample.cpp'), [1, 4, 8, 10]);
      }
    });
  }

  it('flags signed decimal calls with and without a later address', () => {
    const statement = call.replace('()', "(-1.5, +2, 1'000)");
    assert.deepEqual(flaggedLines([statement, `${statement} // 12:34:56:addr:${short}:error`], 'sample.cpp'), [1, 2]);
  });

  it('keeps mixed C++ line endings from hiding comment and string openers', () => {
    for (const eol of ['\r', '\n', '\r\n']) {
      assert.deepEqual(flaggedLines([
        `// note${eol}/* private`, call.replace('()', '(42)'), '*/', `// note${eol}auto s = R"(`, globalCall, ')";',
      ], 'mixed.cpp'), [3, 7]);
    }
  });

  it('distinguishes a macro ending in R from a raw string prefix', () => {
    for (const macro of ['STR', 'STX']) {
      assert.deepEqual(flaggedLines([
        `#define ${macro}`, `auto s = ${macro}"(x"; /* )"`, call, '*/',
      ], 'macro.cpp'), [3]);
    }
  });

  it('guards uncertain C++ context and keeps arguments and later comments visible', () => {
    assert.deepEqual(flaggedLines(['"unterminated', call], 'sample.cpp'), [2]);
    assert.deepEqual(flaggedLines([`std${pair}vector(${short});`, `my_${call} // ${short}`], 'sample.cpp'), [1, 2]);
  });

  it('keeps private text after comment characters in C++ header names', () => {
    const statement = call.replace('()', '(-1)');
    for (const header of ['<foo//bar.h>', '<foo/*bar.h>', '"foo//bar.h"']) {
      for (const [open, close] of [['/*', '*/'], ['auto s = R"(', ')";']]) {
        assert.deepEqual(flaggedLines([`#include ${header} ${open}`, statement, close, statement], 'sample.cpp'), [2, 4]);
      }
    }
  });

  it('finds IPv6 next to fields too long to be hex groups', () => {
    for (const field of ['1700000000', 'deadbeef', 'added']) {
      assert.deepEqual(flaggedLines([`${field}:${short}`, `${short}:${field}`, `${field}:${short}:${field}`]), [1, 2, 3]);
    }
  });

  for (const literal of ['42u', '1L', '1e3', '-2.5e-3f', "1'024ULL"]) {
    it(`flags a standalone call with ${literal} as well as strings and comments`, () => {
      const statement = call.replace('()', `(${literal})`);
      assert.deepEqual(flaggedLines([statement, '/*', statement, '*/', 'auto s = R"(', statement, ')";'], 'sample.cpp'), [1, 3, 6]);
      assert.deepEqual(flaggedLines([statement]), [1]);
    });
  }

  it('flags every scope line including simple C++ calls', () => {
    assert.deepEqual(flaggedLines([`std${pair}vector<int> v;`, `return ns${pair}value;`, `ns${pair}f(other());`,
      `ns${pair}f(); // ns${pair}value`, `ns${pair}f();`, `ns${pair}f("text");`], 'sample.cpp'), [1, 2, 3, 4, 5, 6]);
  });

  for (const [system, path] of [
    ['Linux', ['', 'home', 'Élodie'].join('/')],
    ['macOS', ['', 'Users', '山田'].join('/')],
    ['Windows', ['C:', 'Users', 'Åsa'].join('\\')],
  ]) {
    it(`finds a ${system} home path starting with a non-ASCII name`, () => {
      assert.deepEqual(flaggedLines([`path = ${path}`]), [1]);
    });
  }

  it('flags declarations, split returns and initializers without inferring C++ syntax', () => {
    const ambiguous = call.replace('()', '(variable)');
    assert.deepEqual(flaggedLines([ambiguous, 'return', '/* comment */', call, 'int x =', call], 'sample.cpp'), [1, 4, 6]);
  });

  it('requires review for scope syntax in scripts, even in strings and regexes', () => {
    const lines = [`ns${pair}run();`, `"there${pair}$path"`, `/(?${pair} text)/`, '12:34:56'];
    for (const name of ['source.mjs', 'source.sh', 'source.ts']) {
      assert.deepEqual(flaggedLines(lines, name), [1, 2, 3], name);
    }
    assert.deepEqual(flaggedLines(['#!/bin/sh', ...lines], 'hook'), [2, 3, 4]);
  });

  it('fails on planted email, localhost email, home path, IP, hostname, and token names', () => {
    withTempDir((dir) => {
      const files = [
        ['email.txt', `Contact ${['alice', 'realcorp.org'].join('@')} for details\n`],
        ['local-email.txt', `Mail ${['user', 'localhost'].join('@')}\n`],
        ['home.txt', `Path is ${['', 'home', 'alice', 'projects', 'app'].join('/')}\n`],
        ['ip.txt', `Server at ${['192', '168', '1', '42'].join('.')} is up\n`],
        ['host.txt', `Box is ${['laptop', 'local'].join('.')}\n`],
        ['token-env.txt', `export ${['GITHUB', 'TOKEN'].join('_')}=abc\n`],
        ['token-prefix.txt', `key=${['ghp', '1234567890abcdef'].join('_')}\n`],
      ].map(([name, content]) => {
        const filePath = join(dir, name);
        writeFileSync(filePath, content);
        return filePath;
      });

      const patterns = loadPatterns(PATTERNS_FILE);
      const findings = scanFiles(files, { patterns, exactStrings: [] });

      assert.equal(findings.length, files.length);
      for (let i = 0; i < files.length; i++) {
        assert.equal(findings[i].file, files[i]);
      }
    });
  });

  it('finds a sample of each common token format, and not a bare prefix in prose', () => {
    // Made up, and joined at run time so this file holds no finding.
    const run = (n) => 'a1B2c3D4e5'.repeat(10).slice(0, n);
    const formats = [
      ['sk-ant-', `api03-${run(40)}`],
      ['sk-proj-', run(48)],
      ['github_pat_', `${run(22)}_${run(59)}`],
      ['glpat-', run(20)],
      ['npm_', run(36)],
      ['AKIA', run(16).toUpperCase()],
      ['AIza', run(35)],
      ['xoxb-', `123456789012-123456789012-${run(24)}`],
      ['-----BEGIN PRIVATE KEY', '-----'],
      ['-----BEGIN RSA PRIVATE KEY', '-----'],
      ['-----BEGIN OPENSSH PRIVATE KEY', '-----'],
      ['-----BEGIN PGP PRIVATE KEY BLOCK', '-----'],
    ];
    withTempDir((dir) => {
      const patterns = loadPatterns(PATTERNS_FILE);
      const file = join(dir, 'sample.txt');
      const scan = (text) => {
        writeFileSync(file, text);
        return scanFiles([file], { patterns });
      };
      for (const [prefix, rest] of formats) {
        assert.equal(scan(`key="${prefix}${rest}"\n`).length, 1, `${prefix} sample not found`);
        assert.deepEqual(scan(`A key starts with \`${prefix}\`, then ${prefix}... or ${prefix} and more.\n`), [], prefix);
      }
      assert.deepEqual(scan('npm_config_registry, npm_lifecycle_event and a private key header\n'), []);
    });
  });

  it('allows RFC 2606 placeholder emails regardless of case', () => {
    withTempDir((dir) => {
      const cleanFile = join(dir, 'clean.md');
      writeFileSync(
        cleanFile,
        'Use <you@example.com>, you@Example.com, or YOU@EXAMPLE.ORG as placeholders.\n',
      );

      const patterns = loadPatterns(PATTERNS_FILE);
      const findings = scanFiles([cleanFile], { patterns, exactStrings: [] });

      assert.deepEqual(findings, []);
    });
  });

  it('uses the local exact-strings file in scanRepo when present and handles its absence', () => {
    withTempDir((dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      const targetFile = join(dir, 'notes.md');
      const localFile = join(dir, LOCAL_FILE_NAME);
      writeFileSync(targetFile, 'Ported from SecretCodename repo.\n');
      execFileSync('git', ['add', 'notes.md'], { cwd: dir });

      assert.deepEqual(loadExactStrings(localFile), []);
      assert.deepEqual(
        scanRepo(dir, { patternsFile: PATTERNS_FILE, localFile }),
        [],
      );

      writeFileSync(localFile, '# Blocked exact strings\nSecretCodename\n');
      const findings = scanRepo(dir, { patternsFile: PATTERNS_FILE, localFile });

      assert.equal(findings.length, 1);
      assert.equal(findings[0].file, targetFile);
      assert.equal(findings[0].match, 'SecretCodename');
    });
  });

  it('finds a tracked link whose target names a home folder, whether or not the target exists', () => {
    withTempDir((dir) => {
      const repo = join(dir, 'repo');
      // Joined at run time so this file holds no finding.
      const home = ['', 'home', 'alice'].join('/');
      const existing = join(dir, home);
      mkdirSync(repo);
      mkdirSync(existing, { recursive: true });
      writeFileSync(join(existing, 'notes.txt'), 'nothing personal\n');
      execFileSync('git', ['init', '-q'], { cwd: repo });
      const targets = {
        'to-file': join(existing, 'notes.txt'),
        'to-folder': existing,
        'to-nowhere': `${home}/no-such-file`,
      };
      for (const [name, target] of Object.entries(targets)) symlinkSync(target, join(repo, name));
      execFileSync('git', ['add', '.'], { cwd: repo });

      const findings = scanRepo(repo, { patternsFile: PATTERNS_FILE });
      assert.deepEqual(findings.map(({ file, line, match }) => ({ file, line, match })),
        Object.keys(targets).map((name) => ({ file: join(repo, name), line: 1, match: home })));
    });
  });

  it('passes ordinary links and files, and skips a tracked file that is gone', () => {
    withTempDir((dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      mkdirSync(join(dir, 'docs'));
      mkdirSync(join(dir, 'old'));
      writeFileSync(join(dir, 'docs/a.md'), 'nothing personal\n');
      writeFileSync(join(dir, 'old/b.md'), 'nothing personal\n');
      writeFileSync(join(dir, 'gone.md'), 'nothing personal\n');
      symlinkSync('docs/a.md', join(dir, 'to-file'));
      symlinkSync('docs', join(dir, 'to-folder'));
      symlinkSync('docs/no-such-file', join(dir, 'to-nowhere'));
      execFileSync('git', ['add', '.'], { cwd: dir });
      rmSync(join(dir, 'gone.md'));
      rmSync(join(dir, 'old'), { recursive: true });
      writeFileSync(join(dir, 'old'), 'a file where the folder was\n');

      assert.deepEqual(scanRepo(dir, { patternsFile: PATTERNS_FILE }), []);
    });
  });

  it('git-ignores the local exact-strings file', () => {
    const ignored = execFileSync('git', ['check-ignore', LOCAL_FILE_NAME], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    assert.equal(ignored, LOCAL_FILE_NAME);
  });

  it('does not exempt a tracked symlink at a listed PNG name whose target names a home folder', () => {
    withTempDir((dir) => {
      const repo = join(dir, 'repo');
      const home = ['', 'home', 'alice'].join('/');
      const outside = join(dir, home);
      const target = join(outside, 'valid.png');
      mkdirSync(join(repo, 'docs/images'), { recursive: true });
      mkdirSync(outside, { recursive: true });
      writeFileSync(target, readFileSync(join(REPO_ROOT, PNG_DRAWINGS[0])));
      execFileSync('git', ['init', '-q'], { cwd: repo });
      symlinkSync(target, join(repo, PNG_DRAWINGS[0]));
      execFileSync('git', ['add', PNG_DRAWINGS[0]], { cwd: repo });
      const t = { diagnostic: () => {} };
      assert.throws(() => checkRepo(t, repo, join(repo, LOCAL_FILE_NAME)), /home/);
    });
  });

  it('passes on all tracked files in the real repo', (t) => {
    checkRepo(t, REPO_ROOT, join(REPO_ROOT, LOCAL_FILE_NAME));
  });

  it('passes without a local list and says that names were not checked', () => {
    withTempDir((dir) => {
      execFileSync('git', ['init', '-q'], { cwd: dir });
      writeFileSync(join(dir, 'notes.md'), 'Ported from SecretCodename repo.\n');
      execFileSync('git', ['add', 'notes.md'], { cwd: dir });
      const localFile = join(dir, LOCAL_FILE_NAME);
      const said = [];
      const t = { diagnostic: (text) => said.push(text) };

      checkRepo(t, dir, localFile);
      assert.equal(said.length, 1);
      assert.match(said[0], /names were not checked/);

      writeFileSync(localFile, '# no names yet\n');
      checkRepo(t, dir, localFile);
      assert.equal(said.length, 2, 'a list with no names checks none');

      writeFileSync(localFile, 'OtherCodename\n');
      checkRepo(t, dir, localFile);
      assert.equal(said.length, 2, 'a list with names needs no note');
    });
  });

  it('finds an allowance reading in a file under kit/, and only there', () => {
    withTempDir((dir) => {
      mkdirSync(join(dir, 'kit/docs'), { recursive: true });
      mkdirSync(join(dir, 'docs'));
      writeFileSync(join(dir, 'docs/plan.md'), 'Weekly limit: 98% left\n');
      const file = join(dir, 'kit/docs/a.md');
      writeFileSync(file, 'Read the percentage left. Use 50% of the width, or 20% leftover.\n');
      assert.deepEqual(allowanceReadings(dir), []);
      for (const reading of ['98% left', '97%left', '7 % used', '12.5% Remaining', '96%\nleft']) {
        writeFileSync(file, `Weekly limit: ${reading} (resets on Monday)\n`);
        assert.deepEqual(allowanceReadings(dir).map((f) => f.file), [file], reading);
      }
    });
  });

  it('the kit holds no allowance reading', () => {
    assert.deepEqual(allowanceReadings(REPO_ROOT), []);
  });
});

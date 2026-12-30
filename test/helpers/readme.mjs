// The root README with its folds and picture tables taken off, so that a test can read
// sections by their `## ` headings. Whether something is folded is test/readme-look.test.mjs's to check.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readPlainReadme(root) {
  return readFileSync(join(root, 'README.md'), 'utf8')
    // The long hook line has a code block of its own: put it back into its sentence.
    .replace(/add\n\n +<details>\n +<summary>.*<\/summary>\n\n +```sh\n +(.*)\n +```\n\n +<\/details>\n\n +/, (_, chain) => `add \`${chain}\` `)
    .replace(/<details>\n<summary><h3>(.*?)<\/h3>.*<\/summary>/g, '## $1')
    .replace(/^<details>\n<summary>.*<\/summary>\n/gm, '')
    .replace(/^<\/details>\n/gm, '')
    .replace(/^## Below deck\n/m, '')
    .replace(/^<picture>\n[\s\S]*?<\/picture>\n/gm, '')
    .replace(/^<\/?(table|tr|td)>\n/gm, '')
    .replace(/<img align="left"[^>]*> /g, '')
    .replace(/\n{3,}/g, '\n\n');
}

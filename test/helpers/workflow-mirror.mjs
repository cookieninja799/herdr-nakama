import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './scratch-repo.mjs';

const ROOT_DOCS = 'docs/agents';
const KIT_DOCS = 'kit/docs/agents';
const TO_KIT = '../../kit/docs/agents/';
// An inline link's target. A target with a scheme, or one that is only an anchor, is not relative.
const LINK = /(\]\()(?![a-z][a-z0-9+.-]*:|#)([^)\s]+)/gi;

const isFile = (dir, target) =>
  statSync(join(REPO_ROOT, dir, target.split('#')[0]), { throwIfNoEntry: false })?.isFile() ?? false;

// The relative links in `text` that lead to no file, read from `dir` (a path from the repo root).
export const deadLinks = (text, dir) =>
  [...text.matchAll(LINK)].map((m) => m[2]).filter((target) => !isFile(dir, target));

// The kit's workflow text as the root copy must hold it: a link to a file only the kit has points into the kit.
export const toRootWorkflow = (kitText) =>
  kitText.replace(LINK, (link, open, target) =>
    !isFile(ROOT_DOCS, target) && isFile(KIT_DOCS, target) ? `${open}${TO_KIT}${target}` : link);

export const readRootWorkflow = () => readFileSync(join(REPO_ROOT, ROOT_DOCS, 'workflow.md'), 'utf8');

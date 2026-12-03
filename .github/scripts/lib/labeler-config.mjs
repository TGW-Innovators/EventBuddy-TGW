/**
 * Declarative category label configuration & strict allowlists for EventBuddy PR labeling.
 * WOCS difficulty labels (`level 1`, `level 2`, `level 3`) and `wocs` are NEVER in the
 * path-based classification allowlist, and administrative/triage labels are excluded from
 * linked-issue propagation.
 */

import fs from 'node:fs';
import path from 'node:path';
import { WOCS_LEVEL_LABELS, WOCS_PROGRAM_LABEL } from './constants.mjs';

export const ALLOWED_CATEGORY_LABELS = new Set([
  'backend',
  'frontend',
  'documentation',
  'testing',
  'github-actions',
  'ci'
]);

export const PROTECTED_MANUAL_LABELS = new Set([
  WOCS_PROGRAM_LABEL,
  ...WOCS_LEVEL_LABELS
]);

export const DIFFICULTY_LEVEL_LABELS = new Set(WOCS_LEVEL_LABELS);

/**
 * Explicit allowlist of safe domain/type/program labels permitted to propagate from a
 * verified single linked issue onto a PR. Administrative and triage labels (`wontfix`,
 * `duplicate`, `invalid`, `good first issue`, `help wanted`, `question`, `good-pr`,
 * `good-backend`, etc.) are intentionally excluded.
 */
export const PROPAGATABLE_ISSUE_LABELS = new Set([
  WOCS_PROGRAM_LABEL,
  ...WOCS_LEVEL_LABELS,
  'bug',
  'enhancement',
  'documentation',
  'accessibility',
  'performance',
  'security',
  'backend',
  'frontend',
  'testing',
  'ci',
  'github-actions',
  'javascript',
  'dependencies'
]);

export const CATEGORY_LABEL_DEFINITIONS = {
  backend: {
    name: 'backend',
    color: '1d76db',
    description: 'Changes to the Node.js / Express backend API and services'
  },
  frontend: {
    name: 'frontend',
    color: '5319e7',
    description: 'Changes to the React / Vite frontend client'
  },
  documentation: {
    name: 'documentation',
    color: '0075ca',
    description: 'Improvements or additions to documentation'
  },
  testing: {
    name: 'testing',
    color: 'fbca04',
    description: 'Additions or updates to automated tests and validators'
  },
  'github-actions': {
    name: 'github-actions',
    color: '000000',
    description: 'Pull requests that update GitHub Actions workflows or scripts'
  },
  ci: {
    name: 'ci',
    color: '0e8a16',
    description: 'Continuous integration checks, builds, and workflow validation'
  }
};

/**
 * Parses declarative `.github/labeler.yml` glob rules into `{ label: string[] }`.
 * Rejects protected manual/WOCS labels.
 */
export function parseLabelerConfig(yamlContent) {
  if (!yamlContent || typeof yamlContent !== 'string') {
    throw new Error('Labeler configuration content must be a non-empty string.');
  }

  const rules = {};
  const lines = yamlContent.split(/\r?\n/);
  let currentLabel = null;
  let inGlobs = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (/^[^\s][^:]*:\s*$/.test(rawLine)) {
      const labelName = trimmed.slice(0, -1).trim().replace(/^['"]|['"]$/g, '');
      currentLabel = labelName;
      if (ALLOWED_CATEGORY_LABELS.has(labelName) && !rules[labelName]) {
        rules[labelName] = [];
      }
      inGlobs = false;
      continue;
    }

    if (!currentLabel || !ALLOWED_CATEGORY_LABELS.has(currentLabel)) continue;

    if (/^-?\s*any-glob-to-any-file:\s*$/.test(trimmed)) {
      inGlobs = true;
      continue;
    }

    if (/^-?\s*changed-files:\s*$/.test(trimmed)) {
      inGlobs = false;
      continue;
    }

    if (inGlobs && trimmed.startsWith('-')) {
      const pattern = trimmed.slice(1).trim().replace(/^['"]|['"]$/g, '');
      if (pattern) {
        rules[currentLabel].push(pattern);
      }
    }
  }

  return rules;
}

export function loadLabelerConfig(
  configPath = path.resolve(process.cwd(), '.github/labeler.yml')
) {
  const content = fs.readFileSync(configPath, 'utf8');
  return parseLabelerConfig(content);
}

export function globToRegExp(glob) {
  const normalized = glob.replace(/\\/g, '/').replace(/^\/+/, '');
  let regexStr = '^';
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regexStr += '(?:.*/)?';
          i += 3;
          continue;
        }
        regexStr += '.*';
        i += 2;
        continue;
      }
      regexStr += '[^/]*';
      i += 1;
      continue;
    }
    if (ch === '?') {
      regexStr += '[^/]';
      i += 1;
      continue;
    }
    regexStr += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    i += 1;
  }

  regexStr += '$';
  return new RegExp(regexStr);
}

export function matchesAnyGlob(filePath, globs) {
  if (!filePath || !Array.isArray(globs) || globs.length === 0) {
    return false;
  }
  const normalizedPath = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return globs.some((glob) => globToRegExp(glob).test(normalizedPath));
}

export function classifyChangedFiles(files, rules) {
  if (!Array.isArray(files) || files.length === 0 || !rules || typeof rules !== 'object') {
    return [];
  }

  const filePaths = files
    .map((f) => (typeof f === 'string' ? f : f?.filename))
    .filter(Boolean);

  const matched = [];
  for (const [labelName, globs] of Object.entries(rules)) {
    if (!ALLOWED_CATEGORY_LABELS.has(labelName) || PROTECTED_MANUAL_LABELS.has(labelName)) {
      continue;
    }
    if (filePaths.some((fp) => matchesAnyGlob(fp, globs))) {
      matched.push(labelName);
    }
  }

  return matched;
}

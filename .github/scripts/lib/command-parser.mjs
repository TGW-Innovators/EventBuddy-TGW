/**
 * Strict comment parser and issue-reference extractor for EventBuddy GitHub automation.
 * Ignores commands embedded in fenced code blocks, blockquotes, inline code, or prose.
 */

import { KNOWN_COMMANDS } from './constants.mjs';

export const MALFORMED_ISSUE_REF_PATTERN =
  /(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)[:\s]+#(?!\d+\b)(?!<!--)/i;

/**
 * Parses a GitHub comment body for a standalone slash command.
 *
 * @param {string} body - Raw markdown body of an issue or PR comment
 * @returns {{ command: string, args: string[], rawArgs: string, rawLine: string } | null}
 */
export function parseCommand(body) {
  if (!body || typeof body !== 'string') {
    return null;
  }

  const lines = body.split(/\r?\n/);
  let fenceChar = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    // Track fenced code blocks (``` or ~~~)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) {
        fenceChar = ch;
      } else if (fenceChar === ch) {
        fenceChar = null;
      }
      continue;
    }

    if (fenceChar || trimmed.length === 0 || trimmed.startsWith('>')) {
      continue;
    }

    // Ignore inline-code-wrapped strings like `/claim`
    if (trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length > 2) {
      continue;
    }

    if (!trimmed.startsWith('/')) {
      continue;
    }

    const match = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+(.*))?$/);
    if (!match) {
      continue;
    }

    const cmdName = match[1].toLowerCase();
    if (!KNOWN_COMMANDS.includes(cmdName)) {
      continue;
    }

    const rawArgs = match[2] ? match[2].trim() : '';
    const args = rawArgs.length > 0 ? rawArgs.split(/\s+/) : [];

    return {
      command: cmdName,
      args,
      rawArgs,
      rawLine: trimmed
    };
  }

  return null;
}

/**
 * Parses a GitHub username mention argument (e.g., "@octocat" or "octocat").
 * Validates against GitHub username character rules.
 *
 * @param {string} rawTarget
 * @returns {string | null}
 */
export function parseUsernameArg(rawTarget) {
  if (!rawTarget || typeof rawTarget !== 'string') {
    return null;
  }
  const cleaned = rawTarget.trim().replace(/^@/, '');
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Strips fenced code blocks and HTML comments from markdown before extracting
 * issue references so template placeholders/examples do not match accidentally.
 *
 * @param {string} markdown
 * @returns {string}
 */
export function stripCommentsAndCode(markdown) {
  if (!markdown || typeof markdown !== 'string') return '';

  // Remove fenced code blocks line-by-line (handles both closed and unclosed fences)
  const outLines = [];
  let fenceChar = null;
  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = line.trim().match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) {
        fenceChar = ch;
      } else if (fenceChar === ch) {
        fenceChar = null;
      }
      continue;
    }
    if (!fenceChar) {
      outLines.push(line);
    }
  }

  let cleaned = outLines.join('\n');
  let previous;
  do {
    previous = cleaned;
    cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, '');
  } while (cleaned !== previous);

  // Strip anything after an unclosed HTML comment marker (matching CommonMark rendering)
  const unclosedIdx = cleaned.indexOf('<!--');
  if (unclosedIdx !== -1) {
    cleaned = cleaned.slice(0, unclosedIdx);
  }

  return cleaned;
}

/**
 * Extracts all unique closing/linking issue numbers from a pull request body.
 * Supports standard GitHub keywords: Closes #12, Fixes: #34, Resolves #56.
 *
 * @param {string} body
 * @returns {number[]}
 */
export function extractAllLinkedIssueNumbers(body) {
  const sanitized = stripCommentsAndCode(body);
  if (!sanitized) return [];

  const pattern = /(?:close|closes|closed|fix|fixes|fixed|resolve|resolves|resolved)[:\s]+#(\d+)\b/gi;
  const issueNumbers = [];

  for (const match of sanitized.matchAll(pattern)) {
    const num = parseInt(match[1], 10);
    if (Number.isInteger(num) && num > 0 && !issueNumbers.includes(num)) {
      issueNumbers.push(num);
    }
  }

  return issueNumbers;
}

/**
 * Returns the first linked issue number or null.
 *
 * @param {string} body
 * @returns {number | null}
 */
export function extractLinkedIssueNumber(body) {
  const all = extractAllLinkedIssueNumbers(body);
  return all.length > 0 ? all[0] : null;
}

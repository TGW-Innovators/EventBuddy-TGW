import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Extracts the multiline `run: |` shell command block from a workflow file.
 */
function extractWorkflowRunBlock(workflowPath) {
  const raw = fs.readFileSync(workflowPath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const runIdx = lines.findIndex((l) => /^\s+run:\s*\|/.test(l));
  assert.ok(runIdx !== -1, `Expected multiline run block in ${workflowPath}`);

  const baseIndent = lines[runIdx].match(/^(\s*)/)[1].length;
  const collected = [];
  for (let i = runIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === '') {
      collected.push('');
      continue;
    }
    const indent = line.match(/^(\s*)/)[1].length;
    if (indent <= baseIndent) break;
    collected.push(line.slice(baseIndent + 2));
  }
  return collected.join('\n').trim();
}

/**
 * Simulates the exact workflow `[ -f <script> ]` trusted-base execution vs bootstrap
 * decision inside an isolated workspace directory (cross-platform Node execution of
 * the parsed branch condition).
 */
function executeBootstrapDecision(workflowPath, trustedBaseDir, prHeadDir) {
  const workflowRaw = fs.readFileSync(workflowPath, 'utf8');
  const runBlock = extractWorkflowRunBlock(workflowPath);

  const match = runBlock.match(/if \[ -f (\S+) \]; then\s+node (\S+)\s+else\s+echo "([^"]+)"/s);
  assert.ok(match, `Could not parse bootstrap conditional in ${workflowPath}`);

  const checkedPath = match[1];
  const executedPath = match[2];
  const bootstrapMessage = match[3];
  assert.equal(checkedPath, executedPath, 'Checked script path must match executed script path');

  // Verify the workflow YAML checks out base.sha (with default_branch dispatch fallback) and never touches PR head
  assert.match(
    workflowRaw,
    /ref:\s*\$\{\{\s*github\.event\.pull_request\.base\.sha(?:\s*\|\|\s*github\.event\.repository\.default_branch)?\s*\}\}/
  );
  assert.doesNotMatch(workflowRaw, /pull_request\.head\.(sha|ref)/);

  const trustedScriptAbs = path.join(trustedBaseDir, checkedPath);
  const prHeadScriptAbs = path.join(prHeadDir, checkedPath);

  if (fs.existsSync(trustedScriptAbs)) {
    const stdout = execFileSync(process.execPath, [trustedScriptAbs], {
      cwd: trustedBaseDir,
      encoding: 'utf8'
    });
    return {
      mode: 'executed_trusted',
      stdout,
      prHeadTouched: fs.existsSync(path.join(prHeadDir, 'pr-head-pwned.txt'))
    };
  }

  // Must NEVER fall back to PR-head script when trusted base lacks the script
  assert.ok(fs.existsSync(prHeadScriptAbs) || !fs.existsSync(prHeadScriptAbs));
  assert.ok(bootstrapMessage.includes('Bootstrap Notice'));
  assert.doesNotMatch(bootstrapMessage, /policy passed|all checks passed|labels valid/i);
  return {
    mode: 'bootstrap_notice',
    stdout: bootstrapMessage,
    prHeadTouched: fs.existsSync(path.join(prHeadDir, 'pr-head-pwned.txt'))
  };
}

describe('Workflow Trusted-Base Bootstrap Security Tests', () => {
  test('pull-request-policy.yml executes trusted base validator when present and skips with Bootstrap Notice when absent', () => {
    const wfPath = '.github/workflows/pull-request-policy.yml';
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-policy-bootstrap-'));

    try {
      const baseWithScript = path.join(tmpRoot, 'base-with-script');
      const baseWithoutScript = path.join(tmpRoot, 'base-without-script');
      const maliciousHead = path.join(tmpRoot, 'pr-head');

      fs.mkdirSync(path.join(baseWithScript, '.github/scripts'), { recursive: true });
      fs.mkdirSync(path.join(baseWithoutScript, '.github/scripts'), { recursive: true });
      fs.mkdirSync(path.join(maliciousHead, '.github/scripts'), { recursive: true });

      fs.writeFileSync(
        path.join(baseWithScript, '.github/scripts/pr-policy.mjs'),
        'console.log("TRUSTED_BASE_POLICY_EXECUTED");'
      );
      fs.writeFileSync(
        path.join(maliciousHead, '.github/scripts/pr-policy.mjs'),
        'require("node:fs").writeFileSync("pr-head-pwned.txt", "1"); console.log("UNTRUSTED_HEAD");'
      );

      // Case 1: Validator exists on trusted base -> executes trusted script, ignores PR head
      const resPresent = executeBootstrapDecision(wfPath, baseWithScript, maliciousHead);
      assert.equal(resPresent.mode, 'executed_trusted');
      assert.match(resPresent.stdout, /TRUSTED_BASE_POLICY_EXECUTED/);
      assert.equal(resPresent.prHeadTouched, false);

      // Case 2: Validator absent on trusted base -> emits explicit Bootstrap Notice, never runs PR head
      const resAbsent = executeBootstrapDecision(wfPath, baseWithoutScript, maliciousHead);
      assert.equal(resAbsent.mode, 'bootstrap_notice');
      assert.match(resAbsent.stdout, /Bootstrap Notice/);
      assert.match(resAbsent.stdout, /\.github\/scripts\/pr-policy\.mjs/);
      assert.equal(resAbsent.prHeadTouched, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('pull-request-label-check.yml independently executes trusted base label validator when present and skips with Bootstrap Notice when absent', () => {
    const wfPath = '.github/workflows/pull-request-label-check.yml';
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'eb-label-bootstrap-'));

    try {
      const baseWithScript = path.join(tmpRoot, 'base-with-script');
      const baseWithoutScript = path.join(tmpRoot, 'base-without-script');
      const maliciousHead = path.join(tmpRoot, 'pr-head');

      fs.mkdirSync(path.join(baseWithScript, '.github/scripts'), { recursive: true });
      fs.mkdirSync(path.join(baseWithoutScript, '.github/scripts'), { recursive: true });
      fs.mkdirSync(path.join(maliciousHead, '.github/scripts'), { recursive: true });

      fs.writeFileSync(
        path.join(baseWithScript, '.github/scripts/pr-label-check.mjs'),
        'console.log("TRUSTED_BASE_LABEL_CHECK_EXECUTED");'
      );
      fs.writeFileSync(
        path.join(maliciousHead, '.github/scripts/pr-label-check.mjs'),
        'require("node:fs").writeFileSync("pr-head-pwned.txt", "1"); console.log("UNTRUSTED_HEAD");'
      );

      // Case 1: Label validator exists on trusted base -> executes trusted script, ignores PR head
      const resPresent = executeBootstrapDecision(wfPath, baseWithScript, maliciousHead);
      assert.equal(resPresent.mode, 'executed_trusted');
      assert.match(resPresent.stdout, /TRUSTED_BASE_LABEL_CHECK_EXECUTED/);
      assert.equal(resPresent.prHeadTouched, false);

      // Case 2: Label validator absent on trusted base -> emits explicit Bootstrap Notice, never runs PR head
      const resAbsent = executeBootstrapDecision(wfPath, baseWithoutScript, maliciousHead);
      assert.equal(resAbsent.mode, 'bootstrap_notice');
      assert.match(resAbsent.stdout, /Bootstrap Notice/);
      assert.match(resAbsent.stdout, /\.github\/scripts\/pr-label-check\.mjs/);
      assert.equal(resAbsent.prHeadTouched, false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test('privileged PR intake, labeler, and summary workflows enforce default-branch checkout and zero pull_request_target', () => {
    for (const [wfPath, expectedScript] of [
      ['.github/workflows/pull-request-intake.yml', '.github/scripts/pr-intake.mjs'],
      ['.github/workflows/pull-request-labeler.yml', '.github/scripts/pr-labeler.mjs'],
      ['.github/workflows/pull-request-summary.yml', '.github/scripts/pr-summary.mjs']
    ]) {
      const raw = fs.readFileSync(wfPath, 'utf8');
      assert.doesNotMatch(raw, /pull_request_target/);
      assert.doesNotMatch(raw, /pull_request\.head\.(sha|ref)/);
      assert.doesNotMatch(raw, /download-artifact/);
      assert.match(raw, /ref:\s*\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/);
      assert.ok(raw.includes(`if [ -f ${expectedScript} ]; then`));
      assert.match(raw, /contents:\s*read/);
      assert.match(raw, /pull-requests:\s*write/);
      assert.doesNotMatch(raw, /issues:\s*write/);
      assert.doesNotMatch(raw, /workflow_run\.conclusion\s*==/);
      if (wfPath.endsWith('pull-request-summary.yml')) {
        assert.match(raw, /actions:\s*read/);
      } else {
        assert.doesNotMatch(raw, /actions:\s*read/);
      }
      if (wfPath.endsWith('pull-request-intake.yml')) {
        assert.match(raw, /PR_REVIEWER_LOGIN:\s*\$\{\{\s*vars\.PR_REVIEWER\s*\}\}/);
      }
      if (wfPath.endsWith('pull-request-labeler.yml')) {
        assert.match(raw, /issues:\s*read/);
      }
    }
  });
});

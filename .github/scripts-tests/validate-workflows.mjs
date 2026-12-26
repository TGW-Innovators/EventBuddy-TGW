import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const WORKFLOWS_DIR = '.github/workflows';

export const EXPECTED_PERMISSIONS_BY_WORKFLOW = {
  'ci.yml': { contents: 'read' },
  'codeql.yml': { actions: 'read', contents: 'read', 'security-events': 'write' },
  'issue-intake.yml': { contents: 'read', issues: 'write' },
  'issue-commands.yml': { actions: 'write', contents: 'read', issues: 'write', 'pull-requests': 'write' },
  'issue-assignment-expiry.yml': { actions: 'write', contents: 'read', issues: 'write', 'pull-requests': 'read' },
  'pull-request-policy.yml': { contents: 'read', 'pull-requests': 'read', issues: 'read' },
  'pull-request-label-check.yml': { contents: 'read', 'pull-requests': 'read', issues: 'read' },
  'pull-request-intake.yml': { contents: 'read', 'pull-requests': 'write' },
  'pull-request-labeler.yml': { actions: 'write', contents: 'read', issues: 'read', 'pull-requests': 'write' },
  'pull-request-summary.yml': { contents: 'read', actions: 'read', 'pull-requests': 'write' }
};

export const REQUIRED_WORKFLOWS = [
  'issue-intake.yml',
  'issue-commands.yml',
  'issue-assignment-expiry.yml',
  'pull-request-policy.yml',
  'pull-request-label-check.yml',
  'pull-request-intake.yml',
  'pull-request-labeler.yml',
  'pull-request-summary.yml'
];

function hasCheckoutWithRef(content, expectedRefPattern) {
  const checkoutRegex = new RegExp(
    `uses:\\s*actions\\/checkout@[0-9a-f]{40}(?:\\s*#[^\\r\\n]*)?\\r?\\n\\s+with:\\s*\\r?\\n(?:\\s+(?!-\\s)(?!#)[a-zA-Z0-9_-]+:[^\\r\\n]*\\r?\\n)*?\\s+ref:\\s*${expectedRefPattern.source}`,
    'm'
  );
  return checkoutRegex.test(content);
}

/**
 * Validates a single workflow YAML file content against EventBuddy security,
 * concurrency, pinning, and privilege invariants.
 *
 * @param {string} file
 * @param {string} content
 * @returns {{ valid: boolean, errors: string[], info: string[], declaredPerms: Record<string, string> }}
 */
export function validateWorkflowContent(file, content) {
  const errors = [];
  const info = [];

  // 1. Zero pull_request_target triggers anywhere
  if (content.includes('pull_request_target')) {
    errors.push(
      `Forbidden trigger: pull_request_target detected in ${file}. Use pull_request, issue_comment, or workflow_run instead.`
    );
  } else {
    info.push('Zero pull_request_target triggers');
  }

  // 2. Explicit least-privilege permissions mapping (reject write-all / unmapped scopes)
  if (!/^\s*permissions:/m.test(content)) {
    errors.push(`Missing permissions block in ${file}.`);
  } else {
    info.push('Explicit permissions block present');
  }

  const permMatch = content.match(
    /^permissions:[ \t]*\r?\n((?:[ \t]+[a-z-]+:[ \t]*(?:read|write)[ \t]*(?:#[^\r\n]*)?(?:\r?\n|$))+)/m
  );
  const declaredPerms = {};
  if (!permMatch) {
    errors.push(`Could not parse top-level permissions block in ${file}.`);
  } else {
    for (const pLine of permMatch[1].trim().split(/\r?\n/)) {
      const kv = pLine.trim().match(/^([a-z-]+):\s*(read|write)(?:\s*#.*)?$/);
      if (kv) declaredPerms[kv[1]] = kv[2];
    }
  }

  const expectedPerms = EXPECTED_PERMISSIONS_BY_WORKFLOW[file];
  if (expectedPerms) {
    const actualKeys = Object.keys(declaredPerms).sort();
    const expectedKeys = Object.keys(expectedPerms).sort();
    const sameKeys = JSON.stringify(actualKeys) === JSON.stringify(expectedKeys);
    const sameVals = sameKeys && expectedKeys.every((k) => declaredPerms[k] === expectedPerms[k]);
    if (!sameVals) {
      errors.push(
        `Unexpected permissions in ${file}: got ${JSON.stringify(declaredPerms)}, expected ${JSON.stringify(expectedPerms)}.`
      );
    } else {
      info.push(`Least-privilege permissions verified: ${JSON.stringify(declaredPerms)}`);
    }
  }

  // 3. Enforce full 40-character commit SHA pinning on all external actions
  const usesMatches = content.matchAll(/uses:\s*([^\s#]+)(?:\s*#\s*([^\s\r\n]+))?/g);
  for (const match of usesMatches) {
    const actionRef = match[1];
    const commentTag = match[2];
    const parts = actionRef.split('@');
    if (parts.length !== 2 || !/^[0-9a-f]{40}$/i.test(parts[1])) {
      errors.push(`Unpinned action reference: ${actionRef}. Must pin to a full 40-char commit SHA.`);
    } else {
      info.push(`Pinned action: ${parts[0]}@${parts[1].slice(0, 7)} (${commentTag || 'no tag comment'})`);
    }
  }

  // 4. Reject unsafe concurrency combinations (queue + cancel-in-progress: true)
  if (content.includes('queue:') && /cancel-in-progress:\s*true/.test(content)) {
    errors.push(
      `Unsafe concurrency configuration in ${file}: queue cannot be combined with cancel-in-progress: true.`
    );
  }

  // 5. Reject direct untrusted GitHub event expression interpolation inside run blocks
  const lines = content.split(/\r?\n/);
  let inRun = false;
  let runIndent = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const runMatch = line.match(/^(\s*)run:\s*/);
    if (runMatch) {
      inRun = true;
      runIndent = runMatch[1].length;
      if (/\${{\s*github\.event\.(comment|issue|pull_request|head_commit)\./i.test(line)) {
        errors.push(`Untrusted GitHub expression in run line ${i + 1}: ${line}`);
      }
      continue;
    }

    if (inRun) {
      if (line.trim() === '') continue;
      const indent = line.match(/^(\s*)/)[1].length;
      if (indent <= runIndent && /^[a-zA-Z0-9_-]+:/.test(line.trim())) {
        inRun = false;
      } else if (/\${{\s*github\.event\.(comment|issue|pull_request|head_commit)\./i.test(line)) {
        errors.push(`Untrusted GitHub expression in run block line ${i + 1}: ${line}`);
      }
    }
  }

  // 6. Workflow-specific invariants
  if (file === 'ci.yml' && !content.includes('name: Automation & Workflow Validation')) {
    errors.push('ci.yml must include the Automation & Workflow Validation job.');
  }
  if (file === 'issue-commands.yml' || file === 'issue-assignment-expiry.yml') {
    if (!/group:\s*issue-commands-\$\{\{\s*github\.repository\s*\}\}/.test(content)) {
      errors.push(`${file} must share repo-wide concurrency group issue-commands-\${{ github.repository }}.`);
    }
    if (!/queue:\s*max\b/.test(content) || !/cancel-in-progress:\s*false/.test(content)) {
      errors.push(`${file} must set concurrency queue: max and cancel-in-progress: false.`);
    }
  }
  if (file === 'pull-request-summary.yml') {
    if (!hasCheckoutWithRef(content, /\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/)) {
      errors.push('pull-request-summary.yml must only check out the trusted default branch.');
    }
    if (/head\.(sha|ref)/.test(content) || content.includes('download-artifact')) {
      errors.push('pull-request-summary.yml must never touch PR head refs or download PR artifacts.');
    }
  }
  if (file === 'pull-request-intake.yml') {
    if (!hasCheckoutWithRef(content, /\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/)) {
      errors.push('pull-request-intake.yml must only check out the trusted default branch.');
    }
    if (/head\.(sha|ref)/.test(content) || content.includes('download-artifact')) {
      errors.push('pull-request-intake.yml must never touch PR head refs or download PR artifacts.');
    }
  }
  if (file === 'pull-request-labeler.yml') {
    if (!hasCheckoutWithRef(content, /\$\{\{\s*github\.event\.repository\.default_branch\s*\}\}/)) {
      errors.push('pull-request-labeler.yml must only check out the trusted default branch.');
    }
    if (/head\.(sha|ref)/.test(content) || content.includes('download-artifact')) {
      errors.push('pull-request-labeler.yml must never touch PR head refs or download PR artifacts.');
    }
  }
  if (file === 'pull-request-policy.yml') {
    if (
      !hasCheckoutWithRef(
        content,
        /\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\|\|\s*github\.event\.repository\.default_branch\s*\}\}/
      )
    ) {
      errors.push(
        'pull-request-policy.yml actions/checkout step must configure ref: ${{ github.event.pull_request.base.sha || github.event.repository.default_branch }}.'
      );
    } else {
      info.push('Trusted PR base SHA / default branch checkout enforced');
    }
    if (!/workflow_dispatch:[\s\S]*?pr_number:/.test(content)) {
      errors.push('pull-request-policy.yml must support workflow_dispatch input pr_number for revalidation.');
    }
    if (!/cancel-in-progress:\s*false/.test(content)) {
      errors.push('pull-request-policy.yml must configure cancel-in-progress: false.');
    }
    if (/head\.(sha|ref)/.test(content)) {
      errors.push('pull-request-policy.yml must never reference PR head checkout refs.');
    }
    if (!content.includes('if [ -f .github/scripts/pr-policy.mjs ]; then') || !content.includes('Bootstrap Notice')) {
      errors.push(
        'pull-request-policy.yml must verify .github/scripts/pr-policy.mjs exists in trusted checkout and emit an explicit Bootstrap Notice when absent.'
      );
    } else {
      info.push('Explicit trusted-base bootstrap guard verified');
    }
  }
  if (file === 'pull-request-label-check.yml') {
    if (
      !hasCheckoutWithRef(
        content,
        /\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\|\|\s*github\.event\.repository\.default_branch\s*\}\}/
      )
    ) {
      errors.push(
        'pull-request-label-check.yml actions/checkout step must configure ref: ${{ github.event.pull_request.base.sha || github.event.repository.default_branch }}.'
      );
    } else {
      info.push('Trusted PR base SHA / default branch checkout enforced');
    }
    if (!/workflow_dispatch:[\s\S]*?pr_number:/.test(content)) {
      errors.push('pull-request-label-check.yml must support workflow_dispatch input pr_number for revalidation.');
    }
    if (!/cancel-in-progress:\s*false/.test(content)) {
      errors.push('pull-request-label-check.yml must configure cancel-in-progress: false.');
    }
    if (/head\.(sha|ref)/.test(content)) {
      errors.push('pull-request-label-check.yml must never reference PR head checkout refs.');
    }
    if (!content.includes('if [ -f .github/scripts/pr-label-check.mjs ]; then') || !content.includes('Bootstrap Notice')) {
      errors.push(
        'pull-request-label-check.yml must verify .github/scripts/pr-label-check.mjs exists in trusted checkout and emit an explicit Bootstrap Notice when absent.'
      );
    } else {
      info.push('Explicit trusted-base bootstrap guard verified');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    info,
    declaredPerms
  };
}

export function validateWorkflows() {
  const files = fs
    .readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'));

  console.log(`Validating ${files.length} workflow files in ${WORKFLOWS_DIR}...`);

  let hasErrors = false;

  for (const file of files) {
    const filePath = path.join(WORKFLOWS_DIR, file);
    const content = fs.readFileSync(filePath, 'utf8');
    console.log(`\nChecking ${filePath}:`);

    const result = validateWorkflowContent(file, content);
    for (const msg of result.info) {
      console.log(`  ✔ ${msg}`);
    }
    for (const err of result.errors) {
      console.error(`  ❌ ${err}`);
      hasErrors = true;
    }
  }

  // Ensure all required governance & automation workflows are present
  for (const requiredWorkflow of REQUIRED_WORKFLOWS) {
    if (!files.includes(requiredWorkflow)) {
      console.error(`  ❌ Required workflow file missing: ${requiredWorkflow}`);
      hasErrors = true;
    }
  }

  // 7. Validate dependabot.yml, labeler.yml, actionlint.yaml, and ISSUE_TEMPLATE configuration files
  console.log('\nChecking .github configuration YAML files...');
  const configFiles = [
    '.github/dependabot.yml',
    '.github/labeler.yml',
    '.github/actionlint.yaml',
    ...fs
      .readdirSync('.github/ISSUE_TEMPLATE')
      .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
      .map((f) => path.join('.github/ISSUE_TEMPLATE', f))
  ];
  for (const cfg of configFiles) {
    const raw = fs.readFileSync(cfg, 'utf8');
    if (/\t/.test(raw)) {
      console.error(`  ❌ Tab character detected in YAML file: ${cfg}`);
      hasErrors = true;
    } else if (cfg.endsWith('dependabot.yml')) {
      if (!/^version:\s*2/m.test(raw) || !/^updates:/m.test(raw)) {
        console.error('  ❌ Invalid dependabot.yml: missing version: 2 or updates:');
        hasErrors = true;
      } else {
        console.log(`  ✔ Configuration valid: ${cfg}`);
      }
    } else if (cfg.endsWith('labeler.yml')) {
      if (/\blevel\s+[123]\b|\bwocs\b/i.test(raw)) {
        console.error('  ❌ Invalid labeler.yml: automatic rules must never configure wocs or difficulty level labels.');
        hasErrors = true;
      } else {
        console.log(`  ✔ Configuration valid: ${cfg}`);
      }
    } else if (cfg.endsWith('actionlint.yaml')) {
      if (!/^paths:/m.test(raw)) {
        console.error('  ❌ Invalid actionlint.yaml: missing paths configuration.');
        hasErrors = true;
      } else {
        console.log(`  ✔ Configuration valid: ${cfg}`);
      }
    } else if (cfg.endsWith('config.yml')) {
      if (!/blank_issues_enabled:\s*(true|false)/.test(raw)) {
        console.error('  ❌ Invalid issue template config.yml: missing blank_issues_enabled');
        hasErrors = true;
      } else {
        console.log(`  ✔ Configuration valid: ${cfg}`);
      }
    } else {
      if (!/^name:/m.test(raw) || !/^description:/m.test(raw) || !/^body:/m.test(raw)) {
        console.error(`  ❌ Invalid issue form template: ${cfg}`);
        hasErrors = true;
      } else {
        console.log(`  ✔ Configuration valid: ${cfg}`);
      }
    }
  }

  // 8. Verify MAINTAINER_AUTOMATION.md CodeQL version and SHA match .github/workflows/codeql.yml
  const maintainerDocPath = 'docs/automation/MAINTAINER_AUTOMATION.md';
  const codeqlWorkflowPath = path.join(WORKFLOWS_DIR, 'codeql.yml');
  if (fs.existsSync(maintainerDocPath) && fs.existsSync(codeqlWorkflowPath)) {
    console.log('\nChecking documentation consistency...');
    const codeqlContent = fs.readFileSync(codeqlWorkflowPath, 'utf8');
    const docContent = fs.readFileSync(maintainerDocPath, 'utf8');
    const codeqlRefs = [
      ...codeqlContent.matchAll(/uses:\s*github\/codeql-action\/(?:init|analyze)@([0-9a-f]{40})\s*#\s*(v[^\s\r\n]+)/gi)
    ];

    if (codeqlRefs.length < 2) {
      console.error('  ❌ Could not verify pinned github/codeql-action init/analyze references in codeql.yml.');
      hasErrors = true;
    } else {
      const uniqueShas = [...new Set(codeqlRefs.map((m) => m[1].toLowerCase()))];
      const uniqueVersions = [...new Set(codeqlRefs.map((m) => m[2]))];
      const codeqlRow = docContent
        .split(/\r?\n/)
        .find((line) => line.includes('`.github/workflows/codeql.yml`'));

      if (!codeqlRow) {
        console.error(`  ❌ Missing .github/workflows/codeql.yml inventory row in ${maintainerDocPath}.`);
        hasErrors = true;
      } else if (uniqueShas.length !== 1 || uniqueVersions.length !== 1) {
        console.error('  ❌ codeql.yml init and analyze actions must share the same pinned SHA and version tag.');
        hasErrors = true;
      } else if (!codeqlRow.includes(uniqueVersions[0]) || !codeqlRow.includes(uniqueShas[0])) {
        console.error(
          `  ❌ ${maintainerDocPath} CodeQL row is out of sync with ${codeqlWorkflowPath} (expected ${uniqueVersions[0]} @ ${uniqueShas[0]}).`
        );
        hasErrors = true;
      } else {
        console.log(`  ✔ ${maintainerDocPath} matches ${codeqlWorkflowPath} (${uniqueVersions[0]} @ ${uniqueShas[0]})`);
      }
    }
  }

  // 9. Run actionlint if installed locally or in CI
  console.log('\nChecking workflow syntax with actionlint (if installed)...');
  try {
    execSync('actionlint', { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    console.log('  ✔ actionlint PASSED with 0 errors.');
  } catch (err) {
    const msg = `${err.stderr || ''} ${err.stdout || ''} ${err.message || ''}`;
    if (err.code === 'ENOENT' || msg.includes('not recognized') || msg.includes('not found')) {
      console.log('  ℹ actionlint binary not found locally; structural rules passed and CI enforces actionlint.');
    } else {
      console.error('  ❌ actionlint reported errors:\n', err.stdout || err.stderr || err.message);
      hasErrors = true;
    }
  }

  if (hasErrors) {
    console.error('\nWorkflow security & pinning validation FAILED.');
    process.exit(1);
  } else {
    console.log('\nAll workflow files PASSED security & pinning validation.');
  }
}

if (process.argv[1]?.endsWith('validate-workflows.mjs')) {
  validateWorkflows();
}

#!/usr/bin/env node

/**
 * bootstrap.js — Scaffold a new project from the company-sdk template
 *
 * Usage:
 *   node scripts/bootstrap.js <project-name> [--output <dir>] [--squad <type>]
 *
 * Options:
 *   --output <dir>    Output directory (default: ./projects/<project-name>)
 *   --squad <type>    Squad type: website | mvp | feature | startup (default: startup)
 *
 * Example:
 *   node scripts/bootstrap.js my-saas --squad mvp
 *   node scripts/bootstrap.js landing-page --squad website --output ./projects/landing
 */

const fs = require('fs');
const path = require('path');
const { printNextStub } = require('./lib/next-stub');

// ─── Parse args ──────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
  console.log(`
Usage:
  node scripts/bootstrap.js <project-name> [--output <dir>] [--squad <type>]

Options:
  --output <dir>    Output directory (default: ./projects/<project-name>)
  --squad <type>    Squad type: website | mvp | feature | startup (default: startup)

Example:
  node scripts/bootstrap.js my-saas --squad mvp
  node scripts/bootstrap.js landing-page --squad website --output ./projects/landing
`);
  process.exit(0);
}

const projectName = args[0];
let outputDir = null;
let squadType = 'startup';

for (let i = 1; i < args.length; i++) {
  if (args[i] === '--output' && args[i + 1]) {
    outputDir = args[++i];
  } else if (args[i] === '--squad' && args[i + 1]) {
    squadType = args[++i];
  }
}

const VALID_SQUADS = ['website', 'mvp', 'feature', 'startup'];
if (!VALID_SQUADS.includes(squadType)) {
  console.error(`Invalid squad type: "${squadType}". Valid types: ${VALID_SQUADS.join(', ')}`);
  process.exit(1);
}

const sdkRoot = path.resolve(__dirname, '..');
const templateDir = path.join(sdkRoot, 'project-template');
const squadsDir = path.join(sdkRoot, 'team/squads');
outputDir = outputDir
  ? path.resolve(outputDir)
  : path.resolve(process.cwd(), 'projects', projectName);

// ─── Helpers ─────────────────────────────────────────────────────────────────

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function replacePlaceholders(content, vars) {
  let result = content;
  for (const [key, value] of Object.entries(vars)) {
    result = result.split(`{{${key}}}`).join(value);
    result = result.split(`[${key}]`).join(value);
  }
  return result;
}

function copyAndProcess(src, dest, vars) {
  const content = fs.readFileSync(src, 'utf8');
  const processed = replacePlaceholders(content, vars);
  fs.writeFileSync(dest, processed, 'utf8');
}

// ─── Date utilities ──────────────────────────────────────────────────────────

const now = new Date();
const year = now.getFullYear();
const quarter = Math.ceil((now.getMonth() + 1) / 3);
const releaseId = `v${year}.Q${quarter}.1`;
const dateStr = now.toISOString().split('T')[0];
const timeStr = now.toISOString().replace('T', ' ').slice(0, 16);

// ─── Variables ───────────────────────────────────────────────────────────────

const vars = {
  'PROJECT NAME': projectName,
  PROJECT_NAME:   projectName,
  PROJECT_DIR:    outputDir,
  RELEASE:        releaseId,
  DATE:           dateStr,
  'YYYY-MM-DD HH:MM': timeStr,
  YEAR:           String(year),
  SQUAD:          squadType,
  COMPANY:        projectName,
};

// ─── Run ─────────────────────────────────────────────────────────────────────

console.log(`\nBootstrapping project: ${projectName}`);
console.log(`  Squad:   ${squadType}`);
console.log(`  Output:  ${outputDir}`);
console.log(`  Release: ${releaseId}\n`);

// Check source exists
if (!fs.existsSync(templateDir)) {
  console.error(`Template directory not found: ${templateDir}`);
  process.exit(1);
}

// Check output doesn't already exist
if (fs.existsSync(outputDir)) {
  console.error(`Output directory already exists: ${outputDir}`);
  console.error('Remove it first or use a different --output path.');
  process.exit(1);
}

// Create output directory
ensureDir(outputDir);

// Copy all template files
const templateFiles = fs.readdirSync(templateDir);
let count = 0;

for (const file of templateFiles) {
  const src = path.join(templateDir, file);
  const dest = path.join(outputDir, file);
  const stat = fs.statSync(src);

  if (stat.isFile()) {
    // Collaboration Surface template → surfaces/_template.md, as sdk-init does (§34).
    if (file === 'surface-template.md') {
      ensureDir(path.join(outputDir, 'surfaces'));
      copyAndProcess(src, path.join(outputDir, 'surfaces', '_template.md'), vars);
      console.log(`  ✓ surfaces/_template.md`);
      count++;
      continue;
    }
    copyAndProcess(src, dest, vars);
    console.log(`  ✓ ${file}`);
    count++;
  }
}

// Copy squad file as SQUAD.md
const squadSrc = path.join(squadsDir, `${squadType}.md`);
if (fs.existsSync(squadSrc)) {
  const squadDest = path.join(outputDir, 'SQUAD.md');
  copyAndProcess(squadSrc, squadDest, vars);
  console.log(`  ✓ SQUAD.md  ← ${squadType}.md`);
  count++;
}

// Shared SDK docs + protocol/ per-section views — the same set sdk-init copies.
const protocolSectionsSrc = path.join(sdkRoot, 'protocol');
if (fs.existsSync(protocolSectionsSrc)) {
  ensureDir(path.join(outputDir, 'protocol'));
  for (const f of fs.readdirSync(protocolSectionsSrc).filter(n => n.endsWith('.md'))) {
    fs.copyFileSync(path.join(protocolSectionsSrc, f), path.join(outputDir, 'protocol', f));
  }
  console.log(`  ✓ protocol/  (per-section views)`);
}
const extras = ['SDK.md', 'protocol.md', 'protocol-core.md', 'protocol-reference.md', 'AGENTS.md', 'STRATEGY.md', 'CHARTER.md'];
for (const extra of extras) {
  const src = path.join(sdkRoot, extra);
  if (fs.existsSync(src)) {
    const dest = path.join(outputDir, extra);
    copyAndProcess(src, dest, vars);
    console.log(`  ✓ ${extra}`);
    count++;
  }
}

// team/ — roles, levels, squads (agents read these at activation)
function copyDir(src, dest) {
  if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src)) {
    const s = path.join(src, entry);
    const d = path.join(dest, entry);
    fs.statSync(s).isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d);
  }
}
const teamSrc = path.join(sdkRoot, 'team');
if (fs.existsSync(teamSrc)) {
  copyDir(teamSrc, path.join(outputDir, 'team'));
  console.log(`  ✓ team/  (roles, levels, squads)`);
  count++;
}

// .claude harness — skills (incl. /ask), generated role subagents, Greg output style
for (const sub of ['skills', 'agents', 'output-styles', 'commands']) {
  const src = path.join(sdkRoot, '.claude', sub);
  if (fs.existsSync(src)) {
    copyDir(src, path.join(outputDir, '.claude', sub));
    console.log(`  ✓ .claude/${sub}/`);
    count++;
  }
}

// .claude/settings.json — same shape as sdk-init (keep in sync with scripts/init.js §2):
// permissions scoped to the SDK's own scripts (never blanket Bash(node:*)), Greg output style,
// and hooks that run the SDK's scripts by absolute path (projects carry no scripts/).
const claudeSettings = {
  projectName,
  releaseId,
  createdAt: dateStr,
  squad: squadType,
  permissions: {
    allow: ['doc', 'consult', 'status', 'gate-check', 'validate', 'health', 'next', 'resume']
      .map(name => `Bash(node ${path.join(sdkRoot, 'scripts', name + '.js')}:*)`)
  },
  outputStyle: 'Greg',
  hooks: {
    SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [{ type: 'command', command: `node "${path.join(sdkRoot, 'scripts', 'hooks', 'session-start.js')}"` }] }],
    PreToolUse: [{ matcher: 'Edit|Write|NotebookEdit', hooks: [{ type: 'command', command: `node "${path.join(sdkRoot, 'scripts', 'hooks', 'protect-files.js')}"` }] }],
    Stop: [{ hooks: [{ type: 'command', command: `node "${path.join(sdkRoot, 'scripts', 'hooks', 'map-gate.js')}" --stop` }] }],
  }
};
ensureDir(path.join(outputDir, '.claude'));
fs.writeFileSync(path.join(outputDir, '.claude', 'settings.json'), JSON.stringify(claudeSettings, null, 2) + '\n', 'utf8');
console.log(`  ✓ .claude/settings.json`);

// Write .sdkrc — persists SDK source path for sdk-update
const sdkrcPath = path.join(outputDir, '.sdkrc');
fs.writeFileSync(sdkrcPath, JSON.stringify({ sdkPath: sdkRoot, gates: { coverage: `node "${path.join(sdkRoot, 'scripts', 'lib', 'test-capability-coverage.js')}" --project .`, verify: `node "${path.join(sdkRoot, 'scripts', 'verify.js')}" --project .` }, limits: require('./lib/limits').DEFAULT_LIMITS }, null, 2) + '\n', 'utf8');
console.log(`  ✓ .sdkrc  (SDK path persisted for sdk-update)`);

printNextStub(outputDir);
console.log(`\n✅ Project "${projectName}" bootstrapped (${count} files)`);
console.log(`   Path: ${outputDir}`);
console.log(`   Release: ${releaseId}`);
console.log(`\nNext steps:`);
console.log(`  1. Open ${outputDir}/idea.md — fill in your raw idea and iterate with AI`);
console.log(`  2. When ready: copy the brief from idea.md Section 4 and say "Hey Greg" to start Discovery`);
console.log(`  3. Check ${outputDir}/current-status.md — your session continuity file (read this first on every resume)`);
console.log(`  4. Read ${outputDir}/STRATEGY.md — align on the 4 success themes before the team activates`);
console.log(`  5. Activate agents in the order defined in SQUAD.md`);
console.log(`\nUseful doc commands:`);
console.log(`  sdk-doc status ${outputDir}                          # Resume from where you left off`);
console.log(`  sdk-doc log engineering-log.md --role EM --level M1 --goal "..." # Write area log entry`);
console.log(`  sdk-doc pod-update current-status.md --mission "..." --status Active --next "..." # Track mission`);
console.log(`  sdk-doc decision history.md --decision "..." --context "..." --made-by [Role]\n`);

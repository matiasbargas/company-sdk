#!/usr/bin/env node

/**
 * update.js — Sync a project's copy of team-sdk with the latest SDK source
 *
 * Usage (run from the project folder):
 *   node team-sdk/scripts/update.js <sdk-source-path>
 *
 * Or if installed globally as sdk-update:
 *   sdk-update <sdk-source-path>
 *
 * Example:
 *   node team-sdk/scripts/update.js /Users/me/dev/team-sdk
 *   node team-sdk/scripts/update.js ../team-sdk
 *
 * Three project layouts, detected from the cwd:
 *   vendored  <project>/team-sdk/ holds the SDK copy. Everything inside it is SDK-owned:
 *             files are overwritten and files missing from the source are removed.
 *   embedded  The project IS a full SDK copy at its root (AGENTS.md, protocol.md, scripts/)
 *             with its own additions mixed in (role overlays, local roles, skills, scripts).
 *             A differing file is overwritten only when it is a version the SDK once shipped
 *             (checked against the source's git history); local edits are kept and listed
 *             (--force overwrites them). Files the SDK never shipped are never removed.
 *             CLAUDE.md and README.md are the project's own and are never synced.
 *   linked    sdk-init / sdk-bootstrap projects: no copy, .sdkrc sdkPath is this SDK. Only the
 *             harness files init copied into the project root are synced.
 *
 * What it syncs:
 *   team/             Agent prompts, skill ladder, squads, types, office rituals
 *   scripts/          CLI scripts
 *   packages/         Libraries the scripts load (node_modules is never copied)
 *   project-template/ Bootstrap template files
 *   protocol.md, protocol/ and the generated protocol views
 *   SDK.md, AGENTS.md, STRATEGY.md, CHARTER.md, DISCLAIMER.md, package.json
 *   CLAUDE.md, README.md  (vendored layout only)
 *   .claude/{skills,agents,output-styles,commands} into the project root
 *
 * What it does NOT sync (project-specific, never overwritten):
 *   project.md, history.md, current-status.md, idea.md, *-log.md, *-requirements.md
 *   .claude/settings.json and the project-level CLAUDE.md
 *   Any path listed in .sdkrc "update": { "exclude": [...] } (project-relative prefixes)
 */

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { printNextStub } = require('./lib/next-stub');

// ─── Args ─────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);

if (args[0] === '--help' || args[0] === '-h') {
  console.log(`
Usage:
  node team-sdk/scripts/update.js [<sdk-source-path>] [--dry-run] [--force]

Run from the project folder.
If no path is given, reads .sdkrc in the current directory for the SDK path.

Layouts (detected from the current directory):
  vendored  The project has a team-sdk/ subfolder: it is synced and pruned to match the source.
  embedded  The project is a full SDK copy at its root, with its own files mixed in. Files the
            SDK once shipped are updated; local edits are kept and listed; files the SDK never
            shipped are left alone. CLAUDE.md and README.md are never touched. With no path
            and no .sdkrc, the SDK running this script is the source.
  linked    An sdk-init / sdk-bootstrap project (no SDK copy; .sdkrc sdkPath is the SDK):
            syncs the SDK docs, protocol/, team/ and the .claude harness init copied in.

Options:
  --dry-run   Report what would change; write nothing
  --force     Embedded layout: overwrite locally edited SDK files with the source version

.sdkrc keys read by update:
  sdkPath                Default source path
  update.exclude         Project-relative path prefixes never written or removed
  roleOverlays           Directories whose <role>.md overrides team/roles/<role>.md (read by
                         the generated .claude/agents; listed here so update reports them)

Arguments:
  <sdk-source-path>   Path to the team-sdk source to sync from (optional if .sdkrc exists)

Example:
  node team-sdk/scripts/update.js /Users/me/dev/team-sdk
  node team-sdk/scripts/update.js ../team-sdk
  node team-sdk/scripts/update.js
`);
  process.exit(0);
}

const dryRun = args.includes('--dry-run');
const force  = args.includes('--force');

const scriptSdk = path.resolve(__dirname, '..');
const cwd       = path.resolve(process.cwd());

function readSdkrc(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, '.sdkrc'), 'utf8')); } catch (_) { return null; }
}
const sdkrc = readSdkrc(cwd) || {};

// Embedded: a full SDK copy at the project root and no team-sdk/ subfolder. sdk-init projects
// carry AGENTS.md and protocol.md but never scripts/, so they do not match.
const hasVendoredCopy = fs.existsSync(path.join(cwd, 'team-sdk', 'AGENTS.md'));
const looksEmbedded   = !hasVendoredCopy
  && ['AGENTS.md', 'protocol.md', 'scripts'].every(f => fs.existsSync(path.join(cwd, f)));

let sourcePath;
if (args[0] && !args[0].startsWith('--')) {
  sourcePath = path.resolve(args[0]);
} else if (sdkrc.sdkPath) {
  sourcePath = path.resolve(sdkrc.sdkPath);
} else if (looksEmbedded && cwd !== scriptSdk) {
  sourcePath = scriptSdk;
} else {
  console.error('No SDK path provided and .sdkrc not found in current directory.\nPass the SDK path explicitly: sdk-update <sdk-source-path>');
  process.exit(1);
}

// ─── Locate target ────────────────────────────────────────────────────────────

const linkedMode = !looksEmbedded
  && path.resolve(sourcePath) === scriptSdk
  && cwd !== scriptSdk
  && fs.existsSync(path.join(cwd, '.sdkrc'));
const embeddedMode = looksEmbedded && cwd !== path.resolve(sourcePath);

let targetSdk, projectDir;
if (hasVendoredCopy)   { targetSdk = path.join(cwd, 'team-sdk'); projectDir = cwd; }
else if (embeddedMode) { targetSdk = cwd; projectDir = cwd; }
else if (linkedMode)   { targetSdk = cwd; projectDir = cwd; }
else                   { targetSdk = scriptSdk; projectDir = path.resolve(scriptSdk, '..'); } // run from inside team-sdk/

// ─── Validation ───────────────────────────────────────────────────────────────

if (!fs.existsSync(sourcePath)) {
  console.error(`\nError: Source path not found: ${sourcePath}`);
  process.exit(1);
}

const sourceAgents  = path.join(sourcePath, 'AGENTS.md');
if (!fs.existsSync(sourceAgents)) {
  console.error(`\nError: "${sourcePath}" does not look like a team-sdk directory (AGENTS.md not found).`);
  process.exit(1);
}

if (path.resolve(sourcePath) === path.resolve(targetSdk)) {
  console.error('\nError: Source and target are the same directory. Nothing to do.');
  process.exit(1);
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function ensureDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function readFile(filePath) {
  return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : null;
}

const posix = (p) => p.split(path.sep).join('/');

// Project-relative prefixes the project has claimed for itself (.sdkrc update.exclude).
const excludes = ((sdkrc.update && sdkrc.update.exclude) || []).map(p => posix(p).replace(/\/+$/, ''));
function isExcluded(dest) {
  const rel = posix(path.relative(projectDir, dest));
  return excludes.some(p => rel === p || rel.startsWith(p + '/'));
}

// Embedded layout: every blob id the SDK ever shipped at each path, from the source's git
// history. A target file whose content is one of them is an untouched SDK file (safe to
// update or retire); anything else was edited or added by the project.
function blobId(buf) {
  return crypto.createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}
function loadSdkHistory(src) {
  let out;
  try {
    out = execFileSync('git', ['-C', src, '-c', 'core.quotePath=false', 'log', '--format=', '--raw', '--no-abbrev', '--no-renames', 'HEAD'],
      { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (_) {
    return null;
  }
  const map = new Map();
  for (const line of out.split('\n')) {
    const m = line.match(/^:\d+ \d+ ([0-9a-f]+) ([0-9a-f]+) [A-Z]+\t(.+)$/);
    if (!m) continue;
    const set = map.get(m[3]) || new Set();
    set.add(m[1]); set.add(m[2]);
    map.set(m[3], set);
  }
  return map;
}
const history = embeddedMode ? loadSdkHistory(sourcePath) : null;
function shippedBySdk(dest) {
  if (!history) return false;
  const known = history.get(posix(path.relative(targetSdk, dest)));
  return !!known && known.has(blobId(fs.readFileSync(dest)));
}

function syncFile(src, dest, transform) {
  if (isExcluded(dest)) return { status: 'excluded' };
  const raw         = readFile(src);
  if (raw === null) return { status: 'missing' };
  const srcContent  = transform ? transform(raw) : raw;

  const destContent = readFile(dest);
  if (srcContent === destContent) return { status: 'unchanged' };
  if (embeddedMode && destContent !== null && !force && !shippedBySdk(dest)) return { status: 'kept' };

  if (!dryRun) {
    ensureDir(path.dirname(dest));
    fs.writeFileSync(dest, srcContent, 'utf8');
  }
  return { status: destContent === null ? 'added' : 'updated' };
}

function syncDir(srcDir, destDir) {
  const results = [];
  if (!fs.existsSync(srcDir)) return results;

  const entries = fs.readdirSync(srcDir);
  for (const entry of entries) {
    if (SKIP_ENTRIES.has(entry)) continue;
    const src  = path.join(srcDir, entry);
    const dest = path.join(destDir, entry);
    const stat = fs.statSync(src);

    if (stat.isFile()) {
      const rel    = path.relative(targetSdk, dest);
      const result = syncFile(src, dest);
      results.push({ file: rel, ...result });
    } else if (stat.isDirectory()) {
      const sub = syncDir(src, path.join(destDir, entry));
      results.push(...sub);
    }
  }
  return results;
}

// ─── Files and directories to sync ───────────────────────────────────────────

const TOP_LEVEL_FILES = [
  'protocol.md',
  'protocol-core.md',
  'protocol-reference.md',
  'SDK.md',
  'CHARTER.md',
  'AGENTS.md',
  'STRATEGY.md',
  'CLAUDE.md',
  'README.md',
  'DISCLAIMER.md',
  'package.json',
];

const DIRECTORIES = [
  'protocol',
  'team',
  'scripts',
  'packages',
  'project-template',
];

const SKIP_ENTRIES = new Set(['node_modules', '.git', '.DS_Store']);

// Embedded: the project root is the project, so its CLAUDE.md and README.md are its own.
const EMBEDDED_TOP_LEVEL_FILES = TOP_LEVEL_FILES.filter(f => f !== 'CLAUDE.md' && f !== 'README.md');

// Linked mode: exactly what sdk-init copies from the SDK into the project root. Project-owned
// files (CLAUDE.md, history.md, current-status.md, .claude/settings.json, ...) are never touched.
const LINKED_TOP_LEVEL_FILES = ['SDK.md', 'protocol.md', 'protocol-core.md', 'protocol-reference.md', 'AGENTS.md', 'STRATEGY.md', 'CHARTER.md'];
const LINKED_DIRECTORIES     = ['protocol', 'team'];
const LINKED_REMOVE_DIRS     = ['protocol']; // generated views only; team/ may hold project-added roles

// Law docs and generated views are synced verbatim, exactly as sdk-init copies them: their
// [YEAR] / [YYYY-MM-DD] tokens are format templates, not fill-ins.
const linkedTransform = null;

const topLevelFiles = linkedMode ? LINKED_TOP_LEVEL_FILES : embeddedMode ? EMBEDDED_TOP_LEVEL_FILES : TOP_LEVEL_FILES;
const syncDirs      = linkedMode ? LINKED_DIRECTORIES : DIRECTORIES;
const removeDirs    = linkedMode ? LINKED_REMOVE_DIRS : DIRECTORIES;

// ─── Run ─────────────────────────────────────────────────────────────────────

// Legacy .claude/commands/ paths (commands are skills now; see the harness sync below)
// (these live at the project root, not inside team-sdk/)
const sourceCommandsDir = path.join(sourcePath, '.claude', 'commands');
const destCommandsDir   = path.join(projectDir, '.claude', 'commands');

console.log(`\nteam-sdk update`);
console.log(`  Source: ${sourcePath}`);
console.log(`  Target: ${targetSdk}`);
console.log(`  Project: ${projectDir}`);
if (linkedMode) console.log('  Mode: linked project (.sdkrc sdkPath is this SDK; syncing copied harness files)');
if (embeddedMode) {
  console.log('  Mode: embedded SDK (project root is an SDK copy; local edits and local files are kept)');
  if (!history) console.log('  ⚠  Source has no readable git history: every differing file counts as a local edit (use --force to overwrite).');
  if (excludes.length) console.log(`  Excluded (.sdkrc update.exclude): ${excludes.join(', ')}`);
  if (Array.isArray(sdkrc.roleOverlays) && sdkrc.roleOverlays.length) console.log(`  Role overlays (.sdkrc roleOverlays, never synced): ${sdkrc.roleOverlays.join(', ')}`);
}
if (dryRun) console.log('  Mode: DRY RUN (no files written)\n');
else console.log('');

const allResults = [];

// Sync top-level files
for (const file of topLevelFiles) {
  const src    = path.join(sourcePath, file);
  const dest   = path.join(targetSdk, file);
  const result = syncFile(src, dest, linkedTransform);
  allResults.push({ file, ...result });
}

// Sync directories
for (const dir of syncDirs) {
  const srcDir  = path.join(sourcePath, dir);
  const destDir = path.join(targetSdk, dir);
  const results = syncDir(srcDir, destDir);
  allResults.push(...results);
}

// Sync the .claude harness into the project root (not inside team-sdk/):
// skills (incl. /ask), generated agents, output styles, and legacy commands if present.
for (const sub of ['skills', 'agents', 'output-styles', 'commands']) {
  const srcDir = sub === 'commands' ? sourceCommandsDir : path.join(sourcePath, '.claude', sub);
  const dstDir = sub === 'commands' ? destCommandsDir : path.join(projectDir, '.claude', sub);
  if (!fs.existsSync(srcDir)) continue;
  for (const r of syncDir(srcDir, dstDir)) {
    // syncDir labels files relative to targetSdk; relabel them relative to .claude/<sub>.
    r.file = path.join('.claude', sub, path.relative(path.relative(targetSdk, dstDir), r.file));
    allResults.push(r);
  }
}

// ─── Remove obsolete files ────────────────────────────────────────────────────
// Files that exist in target but not in source (inside tracked dirs). In the embedded layout
// only files the SDK itself once shipped, unedited, are retired; everything else is local.

const SKIP_REMOVE = new Set(['CLAUDE.md']); // project-level CLAUDE.md should never be touched
let localOnly = 0;

for (const dir of removeDirs) {
  const destDir = path.join(targetSdk, dir);
  // Prune only folders the source ships: a source without packages/ must not empty the target's.
  if (!fs.existsSync(destDir) || !fs.existsSync(path.join(sourcePath, dir))) continue;

  const walk = (d) => {
    for (const entry of fs.readdirSync(d)) {
      if (SKIP_ENTRIES.has(entry)) continue;
      const fullPath = path.join(d, entry);
      const rel      = path.relative(targetSdk, fullPath);
      const stat     = fs.statSync(fullPath);

      if (stat.isDirectory()) {
        walk(fullPath);
      } else {
        const srcPath = path.join(sourcePath, rel);
        if (fs.existsSync(srcPath) || SKIP_REMOVE.has(entry) || isExcluded(fullPath)) continue;
        if (embeddedMode && !shippedBySdk(fullPath)) { localOnly++; continue; }
        if (!dryRun) fs.unlinkSync(fullPath);
        allResults.push({ file: rel, status: 'removed' });
      }
    }
  };
  walk(destDir);
}

// ─── Report ───────────────────────────────────────────────────────────────────

const added     = allResults.filter(r => r.status === 'added');
const updated   = allResults.filter(r => r.status === 'updated');
const removed   = allResults.filter(r => r.status === 'removed');
const kept      = allResults.filter(r => r.status === 'kept');
const missing   = allResults.filter(r => r.status === 'missing');

if (added.length)   { console.log(`  + ${added.length} added`);     added.forEach(r   => console.log(`      + ${r.file}`)); }
if (updated.length) { console.log(`  ~ ${updated.length} updated`);  updated.forEach(r => console.log(`      ~ ${r.file}`)); }
if (removed.length) { console.log(`  - ${removed.length} removed`);  removed.forEach(r => console.log(`      - ${r.file}`)); }
if (missing.length) { console.log(`  ? ${missing.length} not in source`); missing.forEach(r => console.log(`      ? ${r.file}`)); }
if (kept.length) {
  console.log(`  ! ${kept.length} kept (local edits; the SDK version differs)`);
  kept.forEach(r => console.log(`      ! ${r.file}`));
  console.log(`    Review: diff ${sourcePath}/<file> <file>   Take the SDK version: re-run with --force`);
}
if (localOnly) console.log(`  = ${localOnly} project-local file${localOnly === 1 ? '' : 's'} in SDK folders left alone (never shipped by the SDK)`);

const changed = added.length + updated.length + removed.length;

if (changed === 0) {
  console.log('\n✅ Already up to date. No changes.\n');
} else {
  const verb = dryRun ? 'Would change' : 'Done';
  console.log(`\n${dryRun ? '(dry run) ' : ''}✅ ${verb}: ${changed} file${changed === 1 ? '' : 's'} (${added.length} added, ${updated.length} updated, ${removed.length} removed)\n`);
}

// ─── Version note ─────────────────────────────────────────────────────────────

const srcProtocol  = readFile(path.join(sourcePath, 'protocol.md'));

const versionMatch = (content) => {
  if (!content) return null;
  const m = content.match(/\*\*Version:\*\*\s*([\d.]+)/);
  return m ? m[1] : null;
};

const srcVer  = versionMatch(srcProtocol);
const destVer = versionMatch(readFile(path.join(targetSdk, 'protocol.md')));

if (srcVer && destVer && srcVer !== destVer) {
  console.log(`  Protocol version: ${destVer} → ${srcVer}\n`);
} else if (srcVer) {
  console.log(`  Protocol version: ${srcVer}\n`);
}

printNextStub(projectDir);

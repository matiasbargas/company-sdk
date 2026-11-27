'use strict';

/**
 * markdown.js — Markdown section utilities.
 *
 * Extracted from doc.js Cluster A. Pure functions, no I/O.
 */

/**
 * Find the line index of a heading in a markdown document.
 * @param {string[]} lines - Array of lines
 * @param {string} heading - Heading text (with or without # prefix)
 * @returns {number} Line index, or -1 if not found
 */
function findSectionIndex(lines, heading) {
  // Headings only, and level-aware: "## Pending" never resolves to "### Pending" (harness review,
  // batch 1). "## Parent > Child" addresses a child inside its parent. The single implementation:
  // scripts/lib/doc-utils.js re-exports this one (ratchet F-168, duplicate-implementation-drift).
  const parts = String(heading).split(/\s+>\s+/);
  let from = 0;
  let to = lines.length;
  let idx = -1;
  for (const part of parts) {
    idx = findHeadingInRange(lines, part, from, to);
    if (idx === -1) return -1;
    from = idx + 1;
    to = findSectionEnd(lines, idx);
  }
  return idx;
}

function findHeadingInRange(lines, heading, from, to) {
  const hashes = heading.trim().match(/^(#+)\s/);
  const wantLevel = hashes ? hashes[1].length : 0;
  const wantText = heading.toLowerCase().replace(/^#+\s*/, '').trim();
  for (let i = from; i < to; i++) {
    const level = getSectionLevel(lines[i]);
    if (level === 0) continue;
    if (wantLevel && level !== wantLevel) continue;
    if (lines[i].toLowerCase().replace(/^#+\s*/, '').trim() === wantText) return i;
  }
  return -1;
}

/**
 * Get the heading level of a markdown line.
 * @param {string} line
 * @returns {number} Heading level (1-6), or 0 if not a heading
 */
function getSectionLevel(line) {
  const match = line.match(/^(#+)\s/);
  return match ? match[1].length : 0;
}

/**
 * Find the end index of a section (the line before the next same-or-higher-level heading).
 * @param {string[]} lines - Array of lines
 * @param {number} startIndex - Index of the section heading
 * @returns {number} End index (exclusive)
 */
function findSectionEnd(lines, startIndex) {
  const startLevel = getSectionLevel(lines[startIndex]);
  for (let i = startIndex + 1; i < lines.length; i++) {
    const level = getSectionLevel(lines[i]);
    if (level > 0 && level <= startLevel) {
      return i;
    }
  }
  return lines.length;
}

/**
 * Extract the content of a named section from markdown text.
 * @param {string} content - Full markdown content
 * @param {string} heading - Section heading to find
 * @returns {{ start: number, end: number, content: string }|null}
 */
function findSection(content, heading) {
  const lines = content.split('\n');
  const start = findSectionIndex(lines, heading);
  if (start === -1) return null;
  const end = findSectionEnd(lines, start);
  return {
    start,
    end,
    content: lines.slice(start, end).join('\n'),
  };
}

module.exports = { findSectionIndex, findHeadingInRange, getSectionLevel, findSectionEnd, findSection };

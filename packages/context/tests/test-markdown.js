'use strict';

const { findSectionIndex, getSectionLevel, findSectionEnd, findSection } = require('../src/markdown');

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) { passed++; } else { failed++; console.error(`  FAIL: ${label}`); }
}

console.log('\n  test-markdown.js');

const doc = `# Title
Some intro.

## Section A
Content A line 1.
Content A line 2.

## Section B
Content B.

### Subsection B1
Sub content.

## Section C
Content C.
`.split('\n');

// findSectionIndex
assert(findSectionIndex(doc, 'Section A') === 3, 'Finds Section A');
assert(findSectionIndex(doc, '## Section A') === 3, 'Finds with # prefix');
assert(findSectionIndex(doc, 'section a') === 3, 'Case insensitive');
assert(findSectionIndex(doc, 'Nonexistent') === -1, 'Returns -1 for missing');

// getSectionLevel
assert(getSectionLevel('# Title') === 1, 'H1 level');
assert(getSectionLevel('## Section') === 2, 'H2 level');
assert(getSectionLevel('### Sub') === 3, 'H3 level');
assert(getSectionLevel('Not a heading') === 0, 'Non-heading = 0');

// findSectionEnd
assert(findSectionEnd(doc, 3) === 7, 'Section A ends before Section B');
assert(findSectionEnd(doc, 7) === 13, 'Section B includes subsection');
assert(findSectionEnd(doc, 13) === doc.length, 'Last section ends at EOF');

// findSection
{
  const section = findSection(doc.join('\n'), 'Section A');
  assert(section !== null, 'findSection returns result');
  assert(section.start === 3, 'findSection start');
  assert(section.end === 7, 'findSection end');
  assert(section.content.includes('Content A line 1'), 'findSection content');
}

{
  const missing = findSection(doc.join('\n'), 'Missing');
  assert(missing === null, 'findSection returns null for missing');
}

// Level-aware and headings-only (ratchet F-112/F-168): "## Pending" never resolves to another
// role's "### Pending", and a body line that reads "Pending" is not a heading.
{
  const lines = ['# T', '', 'Pending work is listed below.', '', '## Active', '- a', '', '### Pending', '- other role', '', '## Pending', '- mine', ''];
  assert(findSectionIndex(lines, '## Pending') === 10, '"## Pending" resolves to the level-2 heading only');
  assert(findSectionIndex(lines, 'Pending') === 7, 'an unqualified name takes the first heading, never a body line');
  assert(findSectionIndex(lines, '## Active > ### Pending') === 7, '"Parent > Child" addresses the child inside its parent');
  assert(findSectionIndex(lines, '#### Pending') === -1, 'a level that does not exist is not found');
  assert(findSection(lines.join('\n'), '## Pending').content === '## Pending\n- mine\n', 'findSection returns the right section body');
  assert(require('../../../scripts/lib/doc-utils').findSectionIndex === findSectionIndex, 'doc-utils uses this implementation, not a copy');
}

console.log(`  ${passed} passed, ${failed} failed`);
module.exports = { passed, failed };

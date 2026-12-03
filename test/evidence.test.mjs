// lib/evidence.mjs: what Starwish's judge reads in the job log and result.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceBlock } from '../lib/evidence.mjs';

test('the evidence block lists files, sizes and checks', () => {
  const t = evidenceBlock({ files: [{ path: 'out.png', bytes: 1200 }], checks: [{ name: 'rendered', pass: true }] });
  assert.ok(t.startsWith('EVIDENCE (read back from the written files)'));
  assert.ok(t.includes('out.png'));
  assert.ok(t.includes('1200'));
  assert.ok(t.includes('rendered: pass'));
  assert.ok(!/zip/i.test(t), 'no zip section without a zip');
});

test('the evidence block lists zip entries, and calls only a true check a pass', () => {
  const t = evidenceBlock({
    files: [{ path: 'kit.zip', bytes: 900 }],
    zipEntries: [{ name: 'kit/README.md', bytes: 12 }, { name: 'kit/logo.svg', bytes: 340 }],
    checks: [{ name: 'opened', pass: false }, { name: 'sized', pass: undefined }, { name: 'named', pass: 'yes' }],
  });
  assert.match(t, /Zip entries \(2\):\n {2}kit\/README\.md {2}12 bytes\n {2}kit\/logo\.svg {2}340 bytes/);
  assert.match(t, /opened: FAIL/);
  assert.match(t, /sized: FAIL/);
  assert.match(t, /named: FAIL/);
  assert.doesNotMatch(t, /: pass/);
});

test('an empty list says so', () => {
  assert.match(evidenceBlock({ files: [], checks: [] }), /Files \(0\):\nChecks \(0\):$/);
});

test('facts are printed as lines after the first line, and only when given', () => {
  const t = evidenceBlock({ files: [], checks: [], facts: [{ name: 'Repo', value: 'acme/tiny-shop' }, { name: 'Parts', value: 5 }] });
  assert.match(t, /^EVIDENCE \(read back from the written files\)\nFacts \(2\):\n {2}Repo: acme\/tiny-shop\n {2}Parts: 5\nFiles \(0\):/);
  assert.doesNotMatch(evidenceBlock({ files: [], checks: [] }), /Facts/);
});

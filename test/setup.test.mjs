import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as models from '../lib/models.mjs';
import * as limits from '../lib/limits.mjs';
import { KINDS, isKind } from '../lib/kinds.mjs';
import { isCodeFile, isTextFile, isManifest, isReadme, depthOf, MANIFEST_NAMES } from '../lib/filetypes.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));

test('dependencies are exact and as named', () => {
  assert.deepEqual(pkg.dependencies, { '@anthropic-ai/sdk': '1.15.0', '@dagrejs/dagre': '3.1.4', mermaid: '12.4.1' });
  assert.equal(pkg.devDependencies.yaml, '2.9.1');
  for (const v of [...Object.values(pkg.dependencies), ...Object.values(pkg.devDependencies)]) assert.match(v, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.scripts.test, 'node --test test/*.test.mjs');
  assert.ok(!('type' in pkg));
});

test('lock file names the three packages and they resolve', () => {
  for (const n of ['@anthropic-ai/sdk', '@dagrejs/dagre', 'mermaid']) {
    assert.ok(lock.packages['node_modules/' + n], n + ' in lock');
    assert.equal(lock.packages['node_modules/' + n].version, pkg.dependencies[n]);
    const p = JSON.parse(readFileSync(new URL('../node_modules/' + n + '/package.json', import.meta.url), 'utf8'));
    assert.ok(import.meta.resolve(n), n + ' resolves');
    assert.equal(p.version, pkg.dependencies[n]);
  }
});

test('constants', () => {
  assert.deepEqual({ ...models }, { PICK_MODEL: 'claude-sonnet-5-5', PICK_MAX_TOKENS: 4000, MAP_MODEL: 'claude-sonnet-5-5', MAP_MAX_TOKENS: 12000 });
  assert.deepEqual({ ...limits }, {
    MAX_GITHUB_REQUESTS: 50, MAX_MODEL_CALLS: 3, MAX_MAP_CALLS: 2, MAX_FILES_READ: 40, MAX_MANIFESTS: 5,
    MAX_PATHS_SENT: 2500, README_CHARS: 6000, MANIFEST_CHARS: 4000, FILE_CHARS: 6000, SOURCES_CHARS: 160000,
    MAX_FILE_BYTES: 200000, MIN_PICKED: 5, MIN_FILES_READ: 3, MIN_CODE_FILES: 3, MIN_PARTS: 3, FOLDER_DEPTH: 3,
    INPUT_MAX_FILES: 20, INPUT_FILE_BYTES: 65536,
  });
});

test('kinds', () => {
  assert.deepEqual(KINDS.map((k) => k.id), ['entry', 'core', 'feature', 'interface', 'data', 'tooling', 'tests', 'docs', 'config']);
  for (const f of ['fill', 'stroke', 'darkFill', 'darkStroke']) {
    const vals = KINDS.map((k) => k[f]);
    assert.equal(new Set(vals).size, 9, f + ' distinct');
    for (const v of vals) assert.match(v, /^#[0-9a-f]{6}$/i);
  }
  for (const k of KINDS) assert.ok(k.label);
  assert.ok(isKind('core'));
  assert.ok(!isKind('nope'));
  assert.ok(!isKind(undefined));
  assert.ok(!isKind('toString'));
});

test('file types', () => {
  for (const p of ['src/a.ts', 'a.py', 'x/y.go', 'b.mjs', 'App.vue', 'run.sh']) assert.ok(isCodeFile(p), p);
  for (const p of ['package.json', 'README.md', 'a.yaml', 'logo.png', 'yarn.lock']) assert.ok(!isCodeFile(p), p);
  for (const p of ['src/a.ts', 'README.md', 'a.json', 'Makefile', 'Dockerfile', 'go.mod', 'a.toml', 'x/Gemfile']) assert.ok(isTextFile(p), p);
  for (const p of ['logo.png', 'package-lock.json', 'yarn.lock', 'a.min.js', 'f.woff2', 'a.zip', 'bin.exe', 'Cargo.lock']) assert.ok(!isTextFile(p), p);
  assert.ok(isManifest('deep/Cargo.toml'));
  assert.ok(isManifest('package.json'));
  assert.ok(!isManifest('package-lock.json'));
  assert.equal(MANIFEST_NAMES.length, 18);
  for (const p of ['README.md', 'docs/README', 'readme.rst', 'Readme.txt']) assert.ok(isReadme(p), p);
  assert.ok(!isReadme('README.md/x.js') && !isReadme('READMEX.md') && !isReadme('a/notes.md'));
  assert.equal(depthOf('a.js'), 0);
  assert.equal(depthOf('src/a.js'), 1);
  assert.equal(depthOf('a/b/c.js'), 2);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateMap } from '../lib/validate.mjs';

const here = (p) => fileURLToPath(new URL('./fixtures/' + p, import.meta.url));
const fx = (n) => JSON.parse(readFileSync(here(n), 'utf8'));
// Built as lib/github.mjs does: blob -> file, tree -> dir, anything else (a submodule) left out.
const tree = fx('github/tree.json').tree
  .filter((e) => e.type === 'blob' || e.type === 'tree')
  .map((e) => e.type === 'blob' ? { path: e.path, type: 'file', size: e.size ?? 0 } : { path: e.path, type: 'dir', size: 0 });
const repoRaw = fx('github/repo.json');
const repo = { fullName: repoRaw.full_name, description: repoRaw.description, language: repoRaw.language, topics: repoRaw.topics, defaultBranch: repoRaw.default_branch };
const commit = { sha: fx('github/commit.json').sha, date: fx('github/commit.json').commit.committer.date };
const FILES = ['README.md', 'package.json', 'src/index.js', 'src/server.js', 'src/routes/cart.js', 'src/db/store.js', 'src/lib/price.js', 'test/cart.test.js'];
const sources = FILES.map((path) => ({ path, text: readFileSync(here('github/files/' + path), 'utf8'), cut: false }));

const part = (o = {}) => ({ id: 'a', name: 'A', kind: 'core', purpose: 'p', paths: ['src/index.js'], ...o });
const run = (model, src = sources) =>
  validateMap({ model: { summary: 's', parts: [], links: [], ...model }, tree, sources: src, repo, commit });

test('made-up paths are dropped and listed', () => {
  const r = run({ parts: [part({ paths: ['src/index.js', 'src/nope.js', 'src/Index.js'] })] });
  assert.deepEqual(r.map.parts[0].paths.map((p) => p.path), ['src/index.js']);
  assert.equal(r.dropped.length, 2);
  assert.match(r.dropped[0].what, /src\/nope\.js/);
  assert.equal(r.dropped[0].why, 'not in the repo');
});

test('a final slash on a folder is removed, a slash on a file is not repaired', () => {
  const r = run({ parts: [part({ paths: ['src/db/', 'src/index.js/'] })] });
  assert.deepEqual(r.map.parts[0].paths, [{ path: 'src/db', type: 'dir', read: false }]);
});

test('parts with no path left or no name are dropped', () => {
  const r = run({ parts: [part({ id: 'x', paths: ['nope'] }), part({ id: 'y', name: '  ' }), part({ id: 'z' })] });
  assert.deepEqual(r.map.parts.map((p) => p.id), ['p1']);
  assert.equal(r.dropped.filter((d) => d.what.startsWith('part')).length, 2);
});

test('doubles within a part are merged and at most 12 paths stay', () => {
  const r = run({ parts: [part({ paths: ['src/index.js', 'src/index.js'] })] });
  assert.equal(r.map.parts[0].paths.length, 1);
  const many = tree.slice(0, 12).map((e) => e.path);
  assert.equal(many.length, 12);
  const r2 = run({ parts: [part({ paths: [...many, tree[12].path] })] });
  assert.equal(r2.map.parts[0].paths.length, 12);
  assert.ok(r2.dropped.some((d) => /12/.test(d.why)));
});

test('a submodule path is not in the repo and is dropped', () => {
  const r = run({ parts: [part({ paths: ['src/index.js', 'vendor-lib'] })] });
  assert.deepEqual(r.map.parts[0].paths.map((p) => p.path), ['src/index.js']);
  assert.ok(r.dropped.some((d) => /vendor-lib/.test(d.what) && d.why === 'not in the repo'));
});

test('unknown kind becomes core', () => {
  const r = run({ parts: [part({ kind: 'wizard' })] });
  assert.equal(r.map.parts[0].kind, 'core');
});

test('ids are renamed p1..pN and links follow; first of two same ids keeps the links', () => {
  const r = run({
    parts: [part({ id: 'x', paths: ['src/server.js'] }), part({ id: 'y', paths: ['src/routes/cart.js'] }), part({ id: 'x', paths: ['src/lib'] })],
    links: [{ from: 'x', to: 'y', label: 'l', evidence_path: 'src/server.js', evidence_quote: "import { cartRouter } from './routes/cart.js';" }],
  });
  assert.deepEqual(r.map.parts.map((p) => p.id), ['p1', 'p2', 'p3']);
  assert.deepEqual(r.map.links.map((l) => [l.from, l.to]), [['p1', 'p2']]);
});

test('links to an id whose first part was dropped are not moved onto a later part with that id', () => {
  const r = run({
    parts: [part({ id: 'x', paths: ['nope'] }), part({ id: 'y', paths: ['src/routes/cart.js'] }), part({ id: 'x', paths: ['src/server.js'] })],
    links: [{ from: 'x', to: 'y', label: 'l', evidence_path: 'src/server.js', evidence_quote: "import { cartRouter } from './routes/cart.js';" }],
  });
  assert.equal(r.map.parts.length, 2);
  assert.equal(r.map.links.length, 0);
  assert.ok(r.dropped.some((d) => d.why === 'an end is not a kept part'));
});

test('links follow the renaming when an earlier part is dropped', () => {
  const r = run({
    parts: [part({ id: 'gone', paths: ['nope'] }), part({ id: 'x', paths: ['src/server.js'] }), part({ id: 'y', paths: ['src/routes/cart.js'] })],
    links: [{ from: 'x', to: 'y', label: 'l', evidence_path: 'src/server.js', evidence_quote: "import { cartRouter } from './routes/cart.js';" }],
  });
  assert.deepEqual(r.map.links.map((l) => [l.from, l.to]), [['p1', 'p2']]);
});

const two = [part({ id: 'x', paths: ['src/server.js'] }), part({ id: 'y', paths: ['src/routes/cart.js'] })];
const link = (o = {}) => ({ from: 'x', to: 'y', label: 'l', evidence_path: 'src/server.js', evidence_quote: "import { cartRouter } from './routes/cart.js';", ...o });

test('quote check folds white space on both sides', () => {
  const r = run({ parts: two, links: [link({ evidence_quote: "  import  {\n cartRouter }   from './routes/cart.js';  " })] });
  assert.equal(r.map.links.length, 1);
  const src = [{ path: 'src/server.js', text: 'foo(\n   bar,\n\t baz)  ;', cut: false }];
  const r2 = run({ parts: two, links: [link({ evidence_quote: 'foo( bar, baz) ;' })] }, src);
  assert.equal(r2.map.links.length, 1);
});

test('a quote under 8 characters is dropped', () => {
  const r = run({ parts: two, links: [link({ evidence_quote: 'express' })] });
  assert.equal(r.map.links.length, 0);
  assert.ok(r.dropped.some((d) => /link/.test(d.what)));
});

test('a quote not in the file is dropped', () => {
  const r = run({ parts: two, links: [link({ evidence_quote: "import { other } from './nowhere.js';" })] });
  assert.equal(r.map.links.length, 0);
});

test('a quote from a file that was not read is dropped', () => {
  const r = run({ parts: two, links: [link()] }, sources.filter((s) => s.path !== 'src/server.js'));
  assert.equal(r.map.links.length, 0);
  assert.ok(r.dropped.some((d) => /not one of the files read/.test(d.why)));
});

test('self-links, links to unknown parts and doubles are dropped', () => {
  const r = run({ parts: two, links: [link({ to: 'x' }), link({ to: 'zzz' }), link({ label: 'first' }), link({ label: 'second' })] });
  assert.equal(r.map.links.length, 1);
  assert.equal(r.map.links[0].label, 'first');
  assert.equal(r.map.counts.linksProposed, 4);
  assert.equal(r.map.counts.linksKept, 1);
});

test('at most 30 links stay', () => {
  const links = Array.from({ length: 35 }, (_, i) => link({ from: i % 2 ? 'x' : 'y', to: i % 2 ? 'y' : 'x', label: 'l' + i }));
  const parts = [part({ id: 'x', paths: ['src/server.js'] }), part({ id: 'y', paths: ['src/routes/cart.js'] })];
  // both directions are distinct pairs, so at most 2 survive the merge; use many parts for the cap
  const many = Array.from({ length: 14 }, (_, i) => part({ id: 'm' + i, paths: ['src/server.js'] }));
  const ls = [];
  for (let a = 0; a < 14; a++) for (let b = 0; b < 14; b++) if (a !== b) ls.push({ from: 'm' + a, to: 'm' + b, label: 'l', evidence_path: 'src/server.js', evidence_quote: "import { cartRouter } from './routes/cart.js';" });
  assert.equal(run({ parts: many, links: ls }).map.links.length, 30);
  assert.equal(run({ parts, links }).map.links.length, 2);
});

test('fileCount comes from the tree: folders, files, overlaps counted once', () => {
  const r = run({ parts: [
    part({ id: 'a', paths: ['src'] }),
    part({ id: 'b', paths: ['src/lib', 'src/lib/price.js', 'package.json'] }),
    part({ id: 'c', paths: ['.github'] }),
  ] });
  assert.deepEqual(r.map.parts.map((p) => p.fileCount), [
    tree.filter((e) => e.type === 'file' && e.path.startsWith('src/')).length, 2, 1]);
  assert.equal(r.map.counts.treeFiles, tree.filter((e) => e.type === 'file').length);
});

test('read marks files that are sources', () => {
  const src = sources.filter((s) => s.path === 'src/index.js');
  const r = run({ parts: [part({ paths: ['src/index.js', 'src/server.js', 'src/lib'] })] }, src);
  assert.deepEqual(r.map.parts[0].paths.map((p) => p.read), [true, false, false]);
  assert.deepEqual(r.map.filesRead, ['src/index.js']);
  assert.equal(r.map.counts.filesRead, 1);
});

test('over-long texts are cut and line breaks folded', () => {
  const r = run({
    summary: 'S\nx' + 's'.repeat(400),
    parts: [part({ id: 'x', name: 'n'.repeat(60), purpose: 'a\n\nb' + 'p'.repeat(400), paths: ['src/server.js'] }), part({ id: 'y', paths: ['src/routes/cart.js'] })],
    links: [link({ label: 'l\nm' + 'l'.repeat(60), evidence_quote: "import { cartRouter } from './routes/cart.js';" })],
  });
  assert.equal(r.map.summary.length, 300);
  assert.ok(r.map.summary.startsWith('S x'));
  assert.equal(r.map.parts[0].name.length, 40);
  assert.equal(r.map.parts[0].purpose.length, 280);
  assert.ok(r.map.parts[0].purpose.startsWith('a b'));
  assert.equal(r.map.links[0].label.length, 40);
  const long = 'x'.repeat(200);
  const r2 = run({ parts: two, links: [link({ evidence_quote: long })] }, [{ path: 'src/server.js', text: long, cut: false }]);
  assert.equal(r2.map.links[0].evidenceQuote.length, 160);
});

test('at most 14 parts stay', () => {
  const parts = Array.from({ length: 16 }, (_, i) => part({ id: 'q' + i }));
  const r = run({ parts });
  assert.equal(r.map.parts.length, 14);
  assert.ok(r.dropped.length >= 2);
});

test('map-bad gives ok false with a dropped list', () => {
  const r = validateMap({ model: fx('model/map-bad.json').parsed_output, tree, sources, repo, commit });
  assert.equal(r.ok, false);
  assert.equal(r.map.parts.length, 2);
  assert.ok(r.dropped.length >= 4);
  assert.ok(r.dropped.every((d) => d.what && d.why));
  assert.equal(r.map.links.length, 0);
});

test('map-good gives ok true and the shape of checked-map.json', () => {
  const r = validateMap({ model: fx('model/map-good.json').parsed_output, tree, sources, repo, commit });
  assert.equal(r.ok, true);
  assert.deepEqual(r.map, fx('checked-map.json'));
});

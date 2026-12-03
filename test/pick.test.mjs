import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { folderSummary, pickRequest, keepPicked, pickFallback, pickFiles } from '../lib/pick.mjs';
import { createFakeClaude } from './helpers/fake-claude.mjs';
import { PICK_MODEL, PICK_MAX_TOKENS } from '../lib/models.mjs';
import { MAX_MANIFESTS, MAX_PATHS_SENT, README_CHARS, MANIFEST_CHARS, MAX_FILES_READ } from '../lib/limits.mjs';

const fx = (n) => JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/' + n, import.meta.url)), 'utf8'));
const repo = { fullName: 'acme/tiny-shop', description: 'A tiny shop', language: 'JavaScript', topics: ['shop'] };
const tree = fx('github/tree.json').tree
  .map((e) => ({ path: e.path, type: e.type === 'tree' ? 'dir' : 'file', size: e.size ?? 0 }));
const front = { 'README.md': '# Tiny shop', 'package.json': '{"name":"tiny-shop"}' };
const good = () => fx('model/pick-good.json');
const run = async (replies, t = tree) => {
  const { client, calls } = createFakeClaude(replies);
  const out = await pickFiles({ anthropic: client, repo, tree: t, front });
  return { out, calls };
};

test('folderSummary counts files under each folder and the root', () => {
  const s = folderSummary(tree);
  const by = Object.fromEntries(s.map((x) => [x.path, x.files]));
  assert.equal(by['.'], tree.filter((e) => e.type === 'file').length);
  assert.equal(by.src, tree.filter((e) => e.type === 'file' && e.path.startsWith('src/')).length);
  assert.equal(by['src/db'], 1);
});

test('folderSummary stops at the depth', () => {
  const t = [{ path: 'a/b/c/d/e.js', type: 'file', size: 1 }];
  const paths = folderSummary(t, 2).map((x) => x.path);
  assert.deepEqual(paths.sort(), ['.', 'a', 'a/b']);
});

test('keepPicked drops made-up, binary, duplicate, folder and over-size paths', () => {
  const t = [
    { path: 'a.js', type: 'file', size: 10 }, { path: 'big.js', type: 'file', size: 200001 },
    { path: 'edge.js', type: 'file', size: 200000 }, { path: 'x.png', type: 'file', size: 10 },
    { path: 'src', type: 'dir', size: 0 },
  ];
  assert.deepEqual(keepPicked(['a.js', 'nope.js', 'x.png', 'big.js', 'A.js', 'src', 'edge.js', 'a.js'], t), ['a.js', 'edge.js']);
});

test('keepPicked keeps at most MAX_FILES_READ', () => {
  const t = Array.from({ length: 80 }, (_, i) => ({ path: `f${i}.js`, type: 'file', size: 1 }));
  assert.equal(keepPicked(t.map((e) => e.path), t).length, MAX_FILES_READ);
});

test('pickFallback: manifests, entry points shallowest first, then largest code file per top folder', () => {
  const t = [
    { path: 'package.json', type: 'file', size: 5 },
    { path: 'src/deep/index.js', type: 'file', size: 5 },
    { path: 'main.py', type: 'file', size: 5 },
    { path: 'src/big.js', type: 'file', size: 900 },
    { path: 'src/small.js', type: 'file', size: 9 },
    { path: 'lib/a.js', type: 'file', size: 50 },
    { path: 'pic.png', type: 'file', size: 5000 },
  ];
  assert.deepEqual(pickFallback(t), ['package.json', 'main.py', 'src/deep/index.js', 'lib/a.js', 'src/big.js']);
});

test('pickFiles keeps real paths from one call', async () => {
  const { out, calls } = await run([good()]);
  assert.equal(calls.length, 1);
  assert.equal(out.usedFallback, false);
  assert.equal(out.why, null);
  assert.deepEqual(out.paths, ['package.json', 'README.md', 'src/index.js', 'src/server.js', 'src/routes/cart.js',
    'src/db/store.js', 'src/lib/price.js', 'test/cart.test.js']);
  assert.ok(!out.paths.includes('logo.png'));
  assert.deepEqual(out.reply, good().parsed_output);
});

test('fallback on a refusal, one call', async () => {
  const { out, calls } = await run([fx('model/refusal.json')]);
  assert.equal(calls.length, 1);
  assert.equal(out.usedFallback, true);
  assert.equal(out.why, 'refusal');
  assert.equal(out.reply, null);
  assert.ok(out.paths.length >= 5);
});

test('fallback on a throw, one call', async () => {
  const { out, calls } = await run([new Error('boom')]);
  assert.equal(calls.length, 1);
  assert.equal(out.why, 'threw');
  assert.ok(out.usedFallback && out.paths.length >= 5);
});

test('fallback on an invalid reply, one call', async () => {
  for (const bad of [{ stop_reason: 'end_turn', parsed_output: null }, { stop_reason: 'end_turn', parsed_output: { paths: [1, 2] } },
    { stop_reason: 'end_turn', parsed_output: { paths: 'a' } }, null]) {
    const { out, calls } = await run([bad]);
    assert.equal(calls.length, 1);
    assert.equal(out.why, 'invalid');
    assert.ok(out.usedFallback && out.paths.length >= 5);
    assert.equal(out.reply, null);
  }
});

test('fallback fills up on too few paths, keeping the picked ones first', async () => {
  const r = { stop_reason: 'end_turn', parsed_output: { paths: ['src/lib/price.js', 'nope.js'] } };
  const { out, calls } = await run([r]);
  assert.equal(calls.length, 1);
  assert.equal(out.why, 'too-few');
  assert.equal(out.usedFallback, true);
  assert.equal(out.paths[0], 'src/lib/price.js');
  assert.equal(new Set(out.paths).size, out.paths.length);
  assert.ok(out.paths.length >= 5);
  assert.deepEqual(out.reply, r.parsed_output);
});

test('pickFiles with no reply left does not throw', async () => {
  const { out } = await run([]);
  assert.equal(out.why, 'threw');
});

test('the request holds the caps and the constants', () => {
  const big = Array.from({ length: 5000 }, (_, i) => ({ path: `d${i % 7}/sub/f${i}.js`, type: 'file', size: 10 }));
  const req = pickRequest({
    repo, tree: big,
    front: { 'README.md': 'R'.repeat(20000), 'package.json': 'P'.repeat(20000), 'sub/Cargo.toml': 'C'.repeat(20000) },
  });
  assert.equal(req.model, PICK_MODEL);
  assert.equal(req.max_tokens, PICK_MAX_TOKENS);
  assert.match(req.system, /data/i);
  assert.match(req.system, /instruction/i);
  assert.equal(req.messages.length, 1);
  assert.equal(req.messages[0].role, 'user');
  const text = req.messages[0].content;
  assert.equal(typeof text, 'string');
  assert.equal((text.match(/\.js \(/g) || []).length, MAX_PATHS_SENT);
  assert.equal((text.match(/R+/g) || []).sort((a, b) => b.length - a.length)[0].length, README_CHARS);
  const ps = text.match(/P+/g).filter((s) => s.length > 100);
  assert.equal(ps[0].length, MANIFEST_CHARS);
  assert.equal(text.match(/C{100,}/g)[0].length, MANIFEST_CHARS);
  assert.match(text, /acme\/tiny-shop/);
  assert.match(text, /A tiny shop/);
  assert.match(text, /JavaScript/);
  assert.match(text, /shop/);
  assert.deepEqual(req.output_config.format.type, 'json_schema');
  const s = req.output_config.format.schema;
  assert.deepEqual(s, { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' } } }, required: ['paths'], additionalProperties: false });
});

test('the request sends the shallowest paths first', () => {
  const t = [{ path: 'a/b/c/deep.js', type: 'file', size: 1 }, { path: 'top.js', type: 'file', size: 1 }];
  const text = pickRequest({ repo, tree: t, front: {} }).messages[0].content;
  assert.ok(text.indexOf('top.js') < text.indexOf('deep.js'));
});

test('pickFallback limits manifests so code files still get in', () => {
  const t = Array.from({ length: 60 }, (_, i) => ({ path: `pkgs/p${i}/package.json`, type: 'file', size: 5 }));
  t.push({ path: 'package.json', type: 'file', size: 5 }, { path: 'src/index.js', type: 'file', size: 5 },
    { path: 'src/big.js', type: 'file', size: 99 });
  const out = pickFallback(t);
  assert.equal(out.filter((p) => p.endsWith('package.json')).length, MAX_MANIFESTS);
  assert.equal(out[0], 'package.json');
  assert.ok(out.includes('src/index.js') && out.includes('src/big.js'));
});

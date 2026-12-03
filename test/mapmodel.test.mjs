import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createFakeClaude } from './helpers/fake-claude.mjs';
import { makeCheckedMap, mapRequest, checkShape, MAP_SCHEMA } from '../lib/mapmodel.mjs';
import { MAP_MODEL, MAP_MAX_TOKENS } from '../lib/models.mjs';
import { KINDS } from '../lib/kinds.mjs';

const here = (p) => fileURLToPath(new URL('./fixtures/' + p, import.meta.url));
const fx = (n) => JSON.parse(readFileSync(here(n), 'utf8'));
const tree = fx('github/tree.json').tree
  .filter((e) => e.type === 'blob' || e.type === 'tree')
  .map((e) => e.type === 'blob' ? { path: e.path, type: 'file', size: e.size ?? 0 } : { path: e.path, type: 'dir', size: 0 });
const repoRaw = fx('github/repo.json');
const repo = { fullName: repoRaw.full_name, description: repoRaw.description, language: repoRaw.language, topics: repoRaw.topics, defaultBranch: repoRaw.default_branch };
const commit = { sha: fx('github/commit.json').sha, date: fx('github/commit.json').commit.committer.date };
const FILES = ['README.md', 'package.json', 'src/index.js', 'src/server.js', 'src/routes/cart.js', 'src/db/store.js', 'src/lib/price.js', 'test/cart.test.js'];
const sources = FILES.map((path) => ({ path, text: readFileSync(here('github/files/' + path), 'utf8'), cut: false }));

const good = fx('model/map-good.json');
const bad = fx('model/map-bad.json');
const refusal = fx('model/refusal.json');
const badShape = { stop_reason: 'end_turn', parsed_output: { summary: 'x', parts: 'nope', links: [] } };
const nullParsed = { stop_reason: 'end_turn', parsed_output: null };
const boom = () => new Error('network down');
const userText = (c) => c.messages[0].content;

const run = (replies, extra = {}) => {
  const { client, calls } = createFakeClaude(replies);
  return makeCheckedMap({ anthropic: client, repo, commit, tree, sources, ...extra }).then((r) => ({ r, calls }));
};

test('a good first reply gives the checked map in one call', async () => {
  const { r, calls } = await run([good]);
  assert.equal(r.ok, true);
  assert.equal(r.calls, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(r.map, fx('checked-map.json'));
  assert.equal(r.linksProposed, r.map.counts.linksProposed);
});

const cases = [
  ['refusal', refusal, 'refusal', /refus/i],
  ['an error', boom(), 'threw', /network down|failed|error/i],
  ['a bad shape', badShape, 'invalid', /schema|shape/i],
  ['a null reply', nullParsed, 'invalid', /schema|shape/i],
  ['a map with too few parts', bad, 'too-few-parts', /src\/nope\.js/],
];

for (const [name, first, why, pattern] of cases) {
  test(`${name} then good: two calls, the retry names the problem`, async () => {
    const { r, calls } = await run([first, good]);
    assert.equal(r.ok, true);
    assert.equal(r.calls, 2);
    assert.equal(calls.length, 2);
    assert.match(userText(calls[1]), pattern);
    assert.ok(userText(calls[1]).length > userText(calls[0]).length);
    assert.doesNotMatch(userText(calls[0]), /went wrong|was wrong/i);
    assert.deepEqual(r.map, fx('checked-map.json'));
  });
  test(`two ${name} replies: ok false after exactly two calls`, async () => {
    const { r, calls } = await run([first, first, good]);
    assert.equal(r.ok, false);
    assert.equal(r.calls, 2);
    assert.equal(r.why, why);
    assert.equal(calls.length, 2);
  });
}

test('why describes the last attempt', async () => {
  const { r } = await run([refusal, bad]);
  assert.deepEqual([r.ok, r.why, r.calls], [false, 'too-few-parts', 2]);
});

test('map-bad retry lists what was dropped and why', async () => {
  const { calls } = await run([bad, good]);
  assert.match(userText(calls[1]), /not in the repo/);
});

test('save is awaited with 1 and 2 before the reply is used', async () => {
  const events = [];
  const { client } = createFakeClaude([refusal, good]);
  const orig = client.messages.parse;
  client.messages.parse = async (p) => { events.push('call'); return orig(p); };
  const r = await makeCheckedMap({
    anthropic: client, repo, commit, tree, sources,
    save: async (n, reply) => { events.push('save' + n + 'start'); await new Promise((s) => setTimeout(s, 10)); events.push('save' + n + 'end:' + reply.stop_reason); },
    log: (m) => events.push('log'),
  });
  assert.equal(r.ok, true);
  assert.deepEqual(events.filter((e) => e !== 'log'),
    ['call', 'save1start', 'save1end:refusal', 'call', 'save2start', 'save2end:end_turn']);
});

test('save is not called for a call that threw', async () => {
  const saved = [];
  await run([boom(), good], { save: async (n) => { saved.push(n); } });
  assert.deepEqual(saved, [2]);
});

test('request: model, max tokens, schema, system and sources', async () => {
  const { calls } = await run([good]);
  const c = calls[0];
  assert.equal(c.model, MAP_MODEL);
  assert.equal(c.max_tokens, MAP_MAX_TOKENS);
  assert.deepEqual(c.output_config.format, { type: 'json_schema', schema: MAP_SCHEMA });
  assert.match(c.system, /data/i);
  assert.match(c.system, /never (follow )?(any )?instructions|not instructions/i);
  const text = userText(c);
  for (const s of sources) assert.ok(text.includes(s.text), 'has ' + s.path);
  for (const s of sources) assert.ok(text.includes(s.path));
  for (const e of tree.filter((t) => t.type === 'file')) assert.ok(text.includes(e.path));
  assert.match(text, /4 to 14/);
  assert.match(text, /30/);
  assert.match(text, /letter for letter/);
});

test('request puts the path list under MAX_PATHS_SENT', () => {
  const big = Array.from({ length: 3000 }, (_, i) => ({ path: `d/f${i}.js`, type: 'file', size: 1 }));
  const req = mapRequest({ repo, tree: big, sources: [] });
  const n = req.messages[0].content.split('\n').filter((l) => /^d\/f\d+\.js/.test(l)).length;
  assert.equal(n, 2500);
});

test('schema: nine kinds, required fields, no unsupported keywords', () => {
  const part = MAP_SCHEMA.properties.parts.items;
  assert.deepEqual(part.properties.kind.enum, KINDS.map((k) => k.id));
  assert.deepEqual(MAP_SCHEMA.required, ['summary', 'parts', 'links']);
  assert.deepEqual(part.required, ['id', 'name', 'kind', 'purpose', 'paths']);
  assert.deepEqual(MAP_SCHEMA.properties.links.items.required,
    ['from', 'to', 'label', 'evidence_path', 'evidence_quote']);
  const json = JSON.stringify(MAP_SCHEMA);
  assert.doesNotMatch(json, /minLength|maxLength|maxItems|minimum|maximum|pattern/);
});

test('checkShape', () => {
  assert.equal(checkShape(good.parsed_output), true);
  assert.equal(checkShape(null), false);
  assert.equal(checkShape({ ...good.parsed_output, summary: 5 }), false);
  assert.equal(checkShape({ ...good.parsed_output, parts: {} }), false);
  assert.equal(checkShape({ ...good.parsed_output, links: null }), false);
  const p = good.parsed_output.parts[0];
  assert.equal(checkShape({ summary: '', parts: [{ ...p, paths: 'a' }], links: [] }), false);
  assert.equal(checkShape({ summary: '', parts: [{ ...p, paths: [1] }], links: [] }), false);
  assert.equal(checkShape({ summary: '', parts: [{ ...p, name: undefined }], links: [] }), false);
  const l = good.parsed_output.links[0];
  assert.equal(checkShape({ summary: '', parts: [], links: [{ ...l, evidence_quote: 3 }] }), false);
  assert.equal(checkShape({ summary: '', parts: [], links: [l] }), true);
});

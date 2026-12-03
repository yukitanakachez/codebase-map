import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeToolServer } from '../local/fake-tool-server.mjs';
import { createMcpClient, writeBig } from '../lib/mcp.mjs';
import { jobPaths } from '../lib/paths.mjs';
import { findRepo, parseRepoLinks, parseRepoParam } from '../lib/input.mjs';

const one = (text) => parseRepoLinks(text).repos;

test('every accepted link form gives owner and repo', () => {
  for (const form of [
    'github.com/a/b', 'https://github.com/a/b', 'http://github.com/a/b', 'www.github.com/a/b',
    'https://www.github.com/a/b', 'https://github.com/a/b.git', 'https://github.com/a/b/',
    'https://github.com/a/b/tree/main/src', 'https://github.com/a/b/blob/main/x.js', 'https://github.com/a/b/issues',
    'https://github.com/a/b?tab=readme', 'https://github.com/a/b#readme',
  ]) assert.deepEqual(one(`see ${form} please`), [{ owner: 'a', repo: 'b' }], form);
});

test('names with dots, dashes and underscores; the real name keeps its case', () => {
  assert.deepEqual(one('https://github.com/Foo-Bar/my_repo.js'), [{ owner: 'Foo-Bar', repo: 'my_repo.js' }]);
});

test('trailing punctuation is not part of the name', () => {
  for (const t of ['Map github.com/a/b.', 'Map (github.com/a/b)', 'Map github.com/a/b, thanks', 'github.com/a/b.git.', '"https://github.com/a/b";', 'github.com/a/b!']) {
    assert.deepEqual(one(t), [{ owner: 'a', repo: 'b' }], t);
  }
});

test('the same repo twice counts once, letter case ignored', () => {
  assert.equal(one('github.com/A/B and https://github.com/a/b/tree/x').length, 1);
  assert.equal(one('github.com/a/b github.com/a/c').length, 2);
});

test('github pages that are not repos are not repos', () => {
  for (const t of ['github.com/features', 'https://gist.github.com/a/b', 'https://api.github.com/repos', 'api.github.com/a/b', 'github.com/features/copilot', 'github.com/', 'notgithub.com/a/b', 'github.com.evil.io/a/b']) {
    assert.deepEqual(one(t), [], t);
  }
});

test('other hosts and archives set otherHost', () => {
  for (const t of ['https://gitlab.com/a/b', 'bitbucket.org/a/b', 'https://codeberg.org/a/b', 'https://sourceforge.net/projects/x', 'https://example.com/x/y.zip', 'http://x.io/r.tar.gz.', 'https://x.io/r.tgz']) {
    assert.equal(parseRepoLinks(t).otherHost, true, t);
  }
  assert.equal(parseRepoLinks('github.com/a/b').otherHost, false);
  assert.equal(parseRepoLinks('no links, file.zip').otherHost, false);
});

test('parseRepoParam accepts links and plain owner/repo', () => {
  assert.deepEqual(parseRepoParam('a/b').repos, [{ owner: 'a', repo: 'b' }]);
  assert.deepEqual(parseRepoParam(' a/b.git ').repos, [{ owner: 'a', repo: 'b' }]);
  assert.deepEqual(parseRepoParam('https://github.com/a/b').repos, [{ owner: 'a', repo: 'b' }]);
  assert.deepEqual(parseRepoParam('nonsense').repos, []);
  assert.deepEqual(parseRepoParam(42).repos, []);
});

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'agent-input-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const job = join(root, 'job');
  const agent = join(root, 'agent');
  mkdirSync(join(job, 'work'), { recursive: true });
  mkdirSync(agent, { recursive: true });
  writeFileSync(join(agent, 'agent.yaml'), 'harness:\n  run: node agent.mjs\n');
  const paths = jobPaths({ AGENT_JOB_ROOT: job, AGENT_ROOT: agent });
  const server = await startFakeToolServer({ paths });
  t.after(() => server.close());
  const mcp = createMcpClient({ url: server.url, token: server.token });
  await mcp.init();
  return { mcp, paths, job };
}

test('findRepo: params.repo wins over the text; owner/repo works', async (t) => {
  const { mcp, paths } = await setup(t);
  const r = await findRepo({ request: { request: 'map github.com/x/y', params: { repo: 'a/b' } }, mcp, paths });
  assert.deepEqual(r, { ok: true, owner: 'a', repo: 'b', source: 'params' });
});

test('findRepo: the text, and its refusals', async (t) => {
  const { mcp, paths } = await setup(t);
  const f = (request, params) => findRepo({ request: { request, params }, mcp, paths });
  assert.deepEqual(await f('Map https://github.com/a/b.', {}), { ok: true, owner: 'a', repo: 'b', source: 'request' });
  assert.deepEqual(await f('github.com/a/b github.com/A/B', undefined), { ok: true, owner: 'a', repo: 'b', source: 'request' });
  assert.deepEqual(await f('github.com/a/b and github.com/c/d'), { ok: false, reason: 'many-repos' });
  assert.deepEqual(await f('https://gitlab.com/a/b'), { ok: false, reason: 'other-host' });
  assert.deepEqual(await f('hello'), { ok: false, reason: 'no-link' });
  assert.deepEqual(await f('github.com/a/b', { repo: 'c/d e/f' }), { ok: false, reason: 'no-link' });
  assert.deepEqual(await f('x', { repo: 'https://github.com/a/b https://github.com/c/d' }), { ok: false, reason: 'many-repos' });
  assert.deepEqual(await f('x', { repo: 'https://gitlab.com/a/b' }), { ok: false, reason: 'other-host' });
});

test('findRepo never throws for odd input', async (t) => {
  const { mcp, paths } = await setup(t);
  for (const request of [null, undefined, {}, { request: 5 }, { request: null, params: null }, { params: { repo: 7 } }, 'x']) {
    const r = await findRepo({ request, mcp, paths });
    assert.deepEqual(r, { ok: false, reason: 'no-link' });
  }
});

test('findRepo: a link in a nested input file; a binary file is skipped; no folder is fine', async (t) => {
  const { mcp, paths, job } = await setup(t);
  const req = { request: 'please map my repo', params: {} };
  assert.deepEqual(await findRepo({ request: req, mcp, paths }), { ok: false, reason: 'no-link' }); // no input folder
  mkdirSync(join(job, 'input', 'samples'), { recursive: true });
  assert.deepEqual(await findRepo({ request: req, mcp, paths }), { ok: false, reason: 'no-link' }); // empty
  writeFileSync(join(job, 'input', 'a.bin'), Buffer.from('\0\0 github.com/bin/ary\n'));
  assert.deepEqual(await findRepo({ request: req, mcp, paths }), { ok: false, reason: 'no-link' }); // binary skipped
  writeFileSync(join(job, 'input', 'samples', 'repo-link.txt'), 'The repo: https://github.com/Own/Rep.\n');
  assert.deepEqual(await findRepo({ request: req, mcp, paths }), { ok: true, owner: 'Own', repo: 'Rep', source: 'files' });
  writeFileSync(join(job, 'input', 'two.txt'), 'github.com/z/z\n');
  assert.deepEqual(await findRepo({ request: req, mcp, paths }), { ok: false, reason: 'many-repos' });
  // the text's own link means the files are not looked at
  assert.equal((await findRepo({ request: { request: 'github.com/q/q' }, mcp, paths })).source, 'request');
});

test('findRepo: other host in a file when no GitHub repo exists', async (t) => {
  const { mcp, paths, job } = await setup(t);
  mkdirSync(join(job, 'input'), { recursive: true });
  writeFileSync(join(job, 'input', 'n.txt'), 'https://gitlab.com/a/b\n');
  assert.deepEqual(await findRepo({ request: { request: 'hi' }, mcp, paths }), { ok: false, reason: 'other-host' });
});

test('writeBig writes 250,001 characters whole, and keeps surrogate pairs together', async (t) => {
  const { mcp, job } = await setup(t);
  const text = Array.from({ length: 250001 }, (_, i) => (i % 7 === 0 ? 'é' : i % 11 === 0 ? 'é' : 'x')).join('');
  const path = join(job, 'work', 'big file "$x".txt');
  await writeBig(mcp, path, text);
  assert.equal(readFileSync(path, 'utf8'), text);
  assert.equal(text.length, 250001);
  // an emoji straddling the 100,000 boundary
  const emoji = `${'a'.repeat(99999)}😀${'b'.repeat(100000)}😀`;
  const p2 = join(job, 'work', 'emoji.txt');
  await writeBig(mcp, p2, emoji);
  assert.equal(readFileSync(p2, 'utf8'), emoji);
  await writeBig(mcp, join(job, 'work', 'empty.txt'), '');
  assert.equal(readFileSync(join(job, 'work', 'empty.txt'), 'utf8'), '');
});

test('writeBig throws when a write fails', async () => {
  const bad = { call: async () => ({ text: 'no', isError: true }) };
  await assert.rejects(writeBig(bad, '/x', 'abc'));
  const badCmd = { call: async (n) => (n === 'write_file' ? { text: '{}', isError: false } : { text: JSON.stringify({ exit_code: 1 }), isError: false }) };
  await assert.rejects(writeBig(badCmd, '/x', 'a'.repeat(100001)));
});

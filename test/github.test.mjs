import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createGithub, checkRepo, readSources, GithubError } from '../lib/github.mjs';
import { FILE_CHARS, SOURCES_CHARS, MAX_GITHUB_REQUESTS } from '../lib/limits.mjs';
import { createFakeGithub } from './helpers/fake-github.mjs';

const KEY = 'test-github-key';
const REPO = { owner: 'acme', repo: 'tiny-shop' };
const SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const mk = (opts, extra = {}) => {
  const fake = createFakeGithub(opts);
  return { fake, gh: createGithub({ fetch: fake.fetch, token: KEY, ...extra }) };
};
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/github/${name}`, import.meta.url), 'utf8'));
const only = (status, body) => (url, n) => (n === 1 ? { status, body } : undefined);

test('every request is a GET to api.github.com with the three headers', async () => {
  const { fake, gh } = mk();
  const r = await checkRepo(gh, REPO);
  assert.equal(r.ok, true);
  assert.ok(fake.calls.length > 3);
  for (const c of fake.calls) {
    assert.equal(new URL(c.url).host, 'api.github.com');
    assert.equal(c.headers.Authorization, `Bearer ${KEY}`);
    assert.equal(c.headers['User-Agent'], 'codebase-map');
    assert.equal(c.headers['X-GitHub-Api-Version'], '2022-11-28');
  }
  assert.equal(gh.requests, fake.calls.length);
});

test('no token: no Authorization header', async () => {
  const fake = createFakeGithub();
  const gh = createGithub({ fetch: fake.fetch, token: '' });
  await gh.json('/repos/acme/tiny-shop');
  assert.equal('Authorization' in fake.calls[0].headers, false);
});

test('raw asks for the raw media type', async () => {
  const { fake, gh } = mk();
  const text = await gh.raw('/repos/acme/tiny-shop/contents/README.md?ref=x');
  assert.match(text, /tiny-shop/);
  assert.equal(fake.calls[0].headers.Accept, 'application/vnd.github.raw');
});

test('raw gives null for bytes that are not UTF-8', async () => {
  const { gh } = mk({ respond: () => ({ status: 200, body: new Uint8Array([0xff, 0xfe, 0x41]) }) });
  assert.equal(await gh.raw('/repos/acme/tiny-shop/contents/a'), null);
});

test('error kinds by status, and the token is never in the message', async () => {
  const cases = [[404, 'not-found'], [403, 'busy'], [429, 'busy'], [500, 'busy'], [503, 'busy'], [418, 'failed'], [422, 'failed']];
  for (const [status, kind] of cases) {
    const { gh } = mk({ respond: () => ({ status, body: { message: 'x' } }) });
    await assert.rejects(gh.json('/repos/a/b'), (e) => e instanceof GithubError && e.kind === kind && e.status === status && !e.message.includes(KEY), String(status));
  }
});

test('fetch throwing is busy, without the token in the message', async () => {
  const gh = createGithub({ fetch: async () => { throw new Error(`down ${KEY}`); }, token: KEY });
  await assert.rejects(gh.json('/x'), (e) => e.kind === 'busy' && !e.message.includes(KEY));
});

test('a 51st request is never sent', async () => {
  const { fake, gh } = mk();
  for (let i = 0; i < MAX_GITHUB_REQUESTS; i++) await gh.json('/repos/acme/tiny-shop');
  await assert.rejects(gh.json('/repos/acme/tiny-shop'), (e) => e.kind === 'cap');
  assert.equal(fake.calls.length, 50);
  assert.equal(gh.requests, 50);
});

test('checkRepo: 404 is not-found', async () => {
  const { gh } = mk();
  assert.deepEqual(await checkRepo(gh, { owner: 'nobody', repo: 'nothing' }), { ok: false, reason: 'not-found' });
});

test('checkRepo: private is not-found', async () => {
  const { gh } = mk({ respond: only(200, { ...fixture('repo.json'), private: true }) });
  assert.deepEqual(await checkRepo(gh, REPO), { ok: false, reason: 'not-found' });
});

test('checkRepo: size 0 is empty', async () => {
  const { gh } = mk({ respond: only(200, { ...fixture('repo.json'), size: 0 }) });
  assert.deepEqual(await checkRepo(gh, REPO), { ok: false, reason: 'empty' });
});

test('checkRepo: commits 409 and 404 are empty', async () => {
  for (const status of [409, 404]) {
    const { gh } = mk({ respond: (url) => (url.includes('/commits/') ? { status, body: { message: 'Git Repository is empty.' } } : undefined) });
    assert.deepEqual(await checkRepo(gh, REPO), { ok: false, reason: 'empty' }, String(status));
  }
});

test('checkRepo: truncated tree', async () => {
  const { gh } = mk({ respond: (url) => (url.includes('/git/trees/') ? { status: 200, body: { ...fixture('tree.json'), truncated: true } } : undefined) });
  assert.deepEqual(await checkRepo(gh, REPO), { ok: false, reason: 'truncated' });
});

test('checkRepo: fewer than 3 code files', async () => {
  const tree = fixture('tree.json');
  tree.tree = tree.tree.filter((e) => !/\.js$/.test(e.path) || e.path === 'src/index.js');
  const { gh } = mk({ respond: (url) => (url.includes('/git/trees/') ? { status: 200, body: tree } : undefined) });
  assert.deepEqual(await checkRepo(gh, REPO), { ok: false, reason: 'too-little-code' });
});

test('checkRepo: 403, 429 and 503 in the first three requests throw busy', async () => {
  for (const status of [403, 429, 503]) {
    for (const step of [1, 2, 3]) {
      const { gh } = mk({ respond: (url, n) => (n === step ? { status, body: { message: 'x' } } : undefined) });
      await assert.rejects(checkRepo(gh, REPO), (e) => e instanceof GithubError && e.kind === 'busy', `${status} at ${step}`);
    }
  }
});

test('checkRepo: a renamed repo is used under its new name', async () => {
  const fake = createFakeGithub({ respond: (url, n) => (n === 1 ? { status: 200, body: { ...fixture('repo.json'), full_name: 'acme/tiny-shop' } } : undefined) });
  const gh = createGithub({ fetch: fake.fetch, token: KEY });
  const r = await checkRepo(gh, { owner: 'old', repo: 'name' });
  assert.equal(r.ok, true);
  assert.equal(r.repo.fullName, 'acme/tiny-shop');
  assert.match(fake.calls[0].url, /\/repos\/old\/name$/);
  for (const c of fake.calls.slice(1)) assert.match(c.url, /\/repos\/acme\/tiny-shop\//);
});

test('checkRepo: the good answer', async () => {
  const { fake, gh } = mk();
  const r = await checkRepo(gh, REPO);
  assert.deepEqual(r.repo, { fullName: 'acme/tiny-shop', description: 'A tiny shopping cart service', language: 'JavaScript', topics: ['shop', 'cart', 'express'], defaultBranch: 'main' });
  assert.deepEqual(r.commit, { sha: SHA, date: '2026-11-20T09:16:30Z' });
  assert.deepEqual(r.tree.find((e) => e.path === 'src'), { path: 'src', type: 'dir', size: 0 });
  assert.deepEqual(r.tree.find((e) => e.path === 'src/index.js'), { path: 'src/index.js', type: 'file', size: 150 });
  assert.equal(r.tree.some((e) => e.path === 'vendor-lib'), false);
  assert.deepEqual(Object.keys(r.front).sort(), ['README.md', 'package.json']);
  assert.match(r.front['package.json'], /"tiny-shop"/);
  assert.equal(fake.calls.length, 5);
  assert.match(fake.calls[1].url, new RegExp(`/commits/main$`));
  assert.match(fake.calls[2].url, new RegExp(`/git/trees/${SHA}\\?recursive=1$`));
  assert.match(fake.calls[3].url, new RegExp(`/contents/README\\.md\\?ref=${SHA}$`));
});

test('checkRepo: at most 9 requests, a failing manifest is left out', async () => {
  const tree = fixture('tree.json');
  const names = ['Cargo.toml', 'go.mod', 'pyproject.toml', 'Makefile', 'deno.json', 'pom.xml', 'a/package.json'];
  for (const n of names) tree.tree.push({ path: n, mode: '100644', type: 'blob', sha: 'd'.repeat(40), size: 5 });
  const { fake, gh } = mk({
    respond: (url) => {
      if (url.includes('/git/trees/')) return { status: 200, body: tree };
      if (url.includes('/contents/Cargo.toml')) return { status: 500, body: 'boom' };
      if (url.includes('/contents/')) return { status: 200, body: 'text ' + url };
    },
  });
  const r = await checkRepo(gh, REPO);
  assert.equal(r.ok, true);
  assert.equal(fake.calls.length, 9);
  assert.equal('Cargo.toml' in r.front, false);
  assert.ok('package.json' in r.front && 'README.md' in r.front);
  assert.equal('a/package.json' in r.front, false);
});

test('checkRepo: a front file that is not UTF-8 is left out', async () => {
  const { gh } = mk({ respond: (url) => (url.includes('/contents/README.md') ? { status: 200, body: new Uint8Array([0xff, 0xfe]) } : undefined) });
  const r = await checkRepo(gh, REPO);
  assert.equal(r.ok, true);
  assert.equal('README.md' in r.front, false);
});

test('checkRepo: path segments are URL-encoded', async () => {
  const tree = fixture('tree.json');
  tree.tree.push({ path: 'my docs/README.md', mode: '100644', type: 'blob', sha: 'd'.repeat(40), size: 5 });
  tree.tree = tree.tree.filter((e) => e.path !== 'README.md');
  const { fake, gh } = mk({ respond: (url) => (url.includes('/git/trees/') ? { status: 200, body: tree } : undefined) });
  await checkRepo(gh, REPO);
  assert.ok(fake.calls.some((c) => c.url.includes('/contents/my%20docs/README.md?ref=')));
});

const ALL = ['README.md', 'package.json', 'src/index.js', 'src/server.js', 'src/routes/cart.js', 'src/db/store.js', 'src/lib/price.js', 'test/cart.test.js'];
const args = (extra) => ({ fullName: 'acme/tiny-shop', sha: SHA, paths: ALL, front: {}, ...extra });

test('readSources reads the paths in order', async () => {
  const { gh } = mk();
  const out = await readSources(gh, args());
  assert.equal(out.stopped, null);
  assert.deepEqual(out.files.map((f) => f.path), ALL);
  assert.match(out.files[2].text, /import \{ startServer \} from '\.\/server\.js'/);
  assert.equal(out.files[2].cut, false);
});

test('readSources does not fetch what is in front', async () => {
  const { fake, gh } = mk();
  const front = { 'README.md': 'readme text', 'package.json': '{"a":1}' };
  const out = await readSources(gh, args({ front }));
  assert.equal(fake.calls.length, 6);
  assert.equal(fake.calls.some((c) => /contents\/(README\.md|package\.json)/.test(c.url)), false);
  assert.equal(out.files[0].text, 'readme text');
  assert.equal(out.files[1].text, '{"a":1}');
});

test('readSources skips a non-UTF-8 file', async () => {
  const { gh } = mk({ respond: (url) => (url.includes('/src/server.js') ? { status: 200, body: new Uint8Array([0xc3, 0x28]) } : undefined) });
  const out = await readSources(gh, args());
  assert.equal(out.files.some((f) => f.path === 'src/server.js'), false);
  assert.equal(out.files.length, 7);
  assert.equal(out.stopped, null);
});

test('readSources cuts each file to FILE_CHARS', async () => {
  const { gh } = mk({ respond: () => ({ status: 200, body: 'x'.repeat(FILE_CHARS + 500) }) });
  const out = await readSources(gh, args({ paths: ['a.js', 'b.js'] }));
  assert.equal(out.files[0].text.length, FILE_CHARS);
  assert.equal(out.files[0].cut, true);
});

test('readSources cuts the whole set to SOURCES_CHARS and stops adding', async () => {
  const paths = Array.from({ length: 40 }, (_, i) => `f${i}.js`);
  const { fake, gh } = mk({ respond: () => ({ status: 200, body: 'y'.repeat(FILE_CHARS) }) });
  const out = await readSources(gh, args({ paths }));
  const total = out.files.reduce((s, f) => s + f.text.length, 0);
  assert.equal(total, SOURCES_CHARS);
  assert.ok(out.files.length < 40);
  assert.equal(out.stopped, null);
  assert.ok(fake.calls.length <= 40);
});

test('readSources reads at most 40 paths', async () => {
  const paths = Array.from({ length: 60 }, (_, i) => `f${i}.js`);
  const { fake, gh } = mk({ respond: () => ({ status: 200, body: 'z' }) });
  const out = await readSources(gh, args({ paths }));
  assert.equal(out.files.length, 40);
  assert.equal(fake.calls.length, 40);
});

test('readSources stops at the limit and keeps what it has', async () => {
  const { fake, gh } = mk({}, { limit: 3 });
  const out = await readSources(gh, args());
  assert.equal(out.stopped, 'cap');
  assert.equal(out.files.length, 3);
  assert.equal(fake.calls.length, 3);
});

test('readSources stops on a 403 at the third file', async () => {
  const { gh } = mk({ respond: (url, n) => (n === 3 ? { status: 403, body: { message: 'rate limit' } } : undefined) });
  const out = await readSources(gh, args());
  assert.equal(out.stopped, 'busy');
  assert.deepEqual(out.files.map((f) => f.path), ALL.slice(0, 2));
});

test('readSources reports not-found and failed as stopped too, and never throws', async () => {
  for (const [status, stopped] of [[404, 'failed'], [418, 'failed']]) {
    const { gh } = mk({ respond: (url, n) => (n === 2 ? { status, body: 'x' } : undefined) });
    const out = await readSources(gh, args());
    assert.equal(out.stopped, stopped);
    assert.equal(out.files.length, 1);
  }
});

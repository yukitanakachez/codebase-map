// agent.mjs: the whole job, offline, through the stand-in tool server, the fake GitHub and the fake Claude.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeToolServer } from '../local/fake-tool-server.mjs';
import { findChrome } from '../local/find-chrome.mjs';
import { createMcpClient } from '../lib/mcp.mjs';
import { jobPaths } from '../lib/paths.mjs';
import { runJob, runToEnd, countedClaude } from '../agent.mjs';
import { createFakeGithub } from './helpers/fake-github.mjs';
import { createFakeClaude } from './helpers/fake-claude.mjs';
import { CRASH_NOTE, NO_MAP_NOTE, GITHUB_BUSY_NOTE, refusalNote } from '../lib/result.mjs';
import { MIN_FILES_READ } from '../lib/limits.mjs';

const AGENT = dirname(dirname(fileURLToPath(import.meta.url)));
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/model/${name}.json`, import.meta.url), 'utf8'));
const chrome = findChrome();
const LINK = 'https://github.com/acme/tiny-shop';
const PHRASES = ['Checking the repo', 'Reading the code', 'Drawing the map', 'Checking the files', 'Done'];
const MAP_FILES = ['poster.svg', 'map.html', 'architecture.mmd', 'README-snippet.md', 'map.json'];

async function setup(t, { inputFiles = {}, wrapMcp } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-job-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const job = join(root, 'job');
  for (const d of ['input', 'work', 'output', 'tool-output']) mkdirSync(join(job, d), { recursive: true });
  for (const [name, text] of Object.entries(inputFiles)) {
    mkdirSync(dirname(join(job, 'input', name)), { recursive: true });
    writeFileSync(join(job, 'input', name), text);
  }
  const paths = jobPaths({ AGENT_JOB_ROOT: job, AGENT_ROOT: AGENT });
  const server = await startFakeToolServer({ paths, commandEnv: chrome ? { CHROME_PATH: chrome } : {} });
  t.after(() => server.close());
  const real = createMcpClient({ url: server.url, token: server.token });
  await real.init();
  const mcp = wrapMcp ? wrapMcp(real) : real;
  const out = (name) => join(paths.output, name);
  const outputs = () => readdirSync(paths.output).sort();
  const progress = () => server.calls.filter((c) => c.name === 'progress').map((c) => c.args.message);
  return { mcp, paths, server, out, outputs, progress, real };
}

async function job(t, { request = `Please map ${LINK}`, replies = [fixture('pick-good'), fixture('map-good')], respond, params, setupOptions } = {}) {
  const env = await setup(t, setupOptions);
  const gh = createFakeGithub({ respond });
  const claude = createFakeClaude(replies);
  const log = [];
  const args = { request: { request, ...(params ? { params } : {}) }, mcp: env.mcp, paths: env.paths, anthropic: claude.client, githubFetch: gh.fetch, githubToken: 'test-github-key', log: (l) => log.push(l) };
  return { ...env, gh, claude, log, args };
}

const result = (j) => readFileSync(j.out('result.md'), 'utf8');

test('a full job writes the five files, result.md with the evidence, the work files, within the limits', async (t) => {
  const j = await job(t);
  const out = await runJob(j.args);
  assert.deepEqual(out, { ok: true });
  for (const f of MAP_FILES) assert.ok(existsSync(j.out(f)), f);
  assert.equal(existsSync(j.out('poster.png')), Boolean(chrome));
  const md = result(j);
  assert.match(md, /acme\/tiny-shop/);
  assert.ok(md.includes('4b825dc642cb6eb9a060e54bf8d69288fbee4904'));
  const block = md.slice(md.indexOf('EVIDENCE (read back'), md.lastIndexOf('\n```'));
  assert.match(block, /Facts \(10\):/);
  assert.match(block, /Model calls: 2/);
  for (const f of MAP_FILES.filter((x) => chrome || x !== 'poster.png')) {
    assert.ok(block.includes(`  ${f}  ${statSync(j.out(f)).size} bytes`), f);
  }
  if (chrome) assert.ok(block.includes(`  poster.png  ${statSync(j.out('poster.png')).size} bytes`));
  assert.match(block, /every file path in map\.html exists in the repo at this commit \(\d+ of \d+\): pass/);
  assert.match(block, /every arrow's quoted line is in the file it names \(\d+ of \d+\): pass/);
  assert.match(block, /map\.html loads nothing from another site: pass/);
  assert.ok(j.log.includes(block), 'the log got the same block');
  for (const w of ['front.json', 'pick.json', 'sources.json', 'map-model-1.json']) assert.ok(existsSync(join(j.paths.work, w)), w);
  assert.ok(!existsSync(join(j.paths.work, 'map-model-2.json')));
  assert.ok(j.gh.calls.length <= 49, `${j.gh.calls.length} GitHub requests`);
  assert.equal(j.claude.calls.length, 2);
  assert.deepEqual(j.progress(), PHRASES);
  assert.deepEqual(j.outputs().filter((f) => f !== 'poster.png'), ['README-snippet.md', 'architecture.mmd', 'map.html', 'map.json', 'poster.svg', 'result.md']);
});

const REFUSALS = [
  ['no link', { request: 'please map my code' }, 'no-link'],
  ['other host', { request: 'https://gitlab.com/acme/tiny-shop' }, 'other-host'],
  ['two repos', { request: `${LINK} and https://github.com/acme/other` }, 'many-repos'],
  ['404', { request: 'https://github.com/acme/missing' }, 'not-found'],
  ['private', { respond: (url) => (/\/repos\/acme\/tiny-shop$/.test(url) ? { status: 200, body: { ...JSON.parse(readFileSync(new URL('./fixtures/github/repo.json', import.meta.url))), private: true } } : undefined) }, 'not-found'],
  ['empty', { respond: (url) => (/\/repos\/acme\/tiny-shop$/.test(url) ? { status: 200, body: { ...JSON.parse(readFileSync(new URL('./fixtures/github/repo.json', import.meta.url))), size: 0 } } : undefined) }, 'empty'],
  ['truncated', { respond: (url) => (/git\/trees/.test(url) ? { status: 200, body: { sha: 'x', tree: [], truncated: true } } : undefined) }, 'truncated'],
  ['too little code', { respond: (url) => (/git\/trees/.test(url) ? { status: 200, body: { sha: 'x', truncated: false, tree: [{ path: 'a.js', type: 'blob', size: 3 }, { path: 'README.md', type: 'blob', size: 3 }] } } : undefined) }, 'too-little-code'],
];
for (const [name, opts, reason] of REFUSALS) {
  test(`refusal: ${name} writes only result.md, no model call, exit code 0`, async (t) => {
    const j = await job(t, opts);
    const code = await runToEnd(j.args);
    assert.equal(code, 0);
    assert.deepEqual(j.outputs(), ['result.md']);
    assert.equal(result(j), refusalNote(reason));
    assert.equal(j.claude.calls.length, 0);
    assert.ok(j.gh.calls.length <= 9);
    assert.ok(j.log.includes(`stopped: ${reason}`));
    assert.deepEqual(j.progress().filter((p) => !PHRASES.slice(0, 1).includes(p)), []);
  });
}

test('a refused job returns ok false with the reason', async (t) => {
  const j = await job(t, { request: 'nothing here' });
  assert.deepEqual(await runJob(j.args), { ok: false, reason: 'no-link' });
});

test('a link in a file of the input folder works', async (t) => {
  const j = await job(t, { request: 'see the file', setupOptions: { inputFiles: { 'samples/repo-link.txt': `Repo to map:\n${LINK}\n` } } });
  assert.deepEqual(await runJob(j.args), { ok: true });
  assert.ok(existsSync(j.out('map.html')));
});

for (const [name, bad] of [['refusal', fixture('refusal')], ['Error', new Error('boom')], ['bad shape', { stop_reason: 'end_turn', parsed_output: { nope: 1 } }], ['map-bad', fixture('map-bad')]]) {
  test(`a first bad map (${name}) is retried once and the job succeeds with 3 model calls`, async (t) => {
    const j = await job(t, { replies: [fixture('pick-good'), bad, fixture('map-good')] });
    assert.equal(await runToEnd(j.args), 0);
    assert.equal(j.claude.calls.length, 3);
    assert.ok(existsSync(j.out('map.html')));
    assert.match(result(j), /Model calls: 3/);
  });
}

test('two bad maps end with NO_MAP_NOTE, exit 1, 3 model calls, not the crash note', async (t) => {
  const j = await job(t, { replies: [fixture('pick-good'), fixture('refusal'), fixture('map-bad')] });
  assert.equal(await runToEnd(j.args), 1);
  assert.equal(result(j), NO_MAP_NOTE);
  assert.notEqual(result(j), CRASH_NOTE);
  assert.equal(j.claude.calls.length, 3);
  assert.deepEqual(j.outputs(), ['result.md']);
});

test('countedClaude throws at a fourth call', async () => {
  const { client } = createFakeClaude([{}, {}, {}, {}]);
  const c = countedClaude(client, 3);
  for (let i = 0; i < 3; i++) await c.messages.parse({});
  assert.equal(c.count, 3);
  await assert.rejects(() => c.messages.parse({}), /model call/i);
});

test('a refused call A uses the fallback and the job still succeeds', async (t) => {
  const j = await job(t, { replies: [fixture('refusal'), fixture('map-good')] });
  assert.deepEqual(await runJob(j.args), { ok: true });
  assert.equal(j.claude.calls.length, 2);
});

test('a 403 on the third file request goes on with the files already read', async (t) => {
  // The first two content requests are the README and package.json (front matter); the 3rd file request of
  // the reading step is the 5th in all.
  let contents = 0;
  const j = await job(t, { respond: (url) => (/\/contents\//.test(url) && ++contents === 5 ? { status: 403, body: { message: 'rate limit' } } : undefined) });
  assert.deepEqual(await runJob(j.args), { ok: true });
  assert.ok(existsSync(j.out('map.html')));
  assert.match(result(j), /Files read: [4-9]\b/);
});

test('fewer than 3 files read ends with NO_MAP_NOTE and no call B', async (t) => {
  assert.equal(MIN_FILES_READ, 3);
  const j = await job(t, { respond: (url) => (/\/contents\/(?!README|package)/.test(url) ? { status: 403, body: { message: 'rate limit' } } : undefined) });
  assert.equal(await runToEnd(j.args), 1);
  assert.equal(result(j), NO_MAP_NOTE);
  assert.equal(j.claude.calls.length, 1, 'only call A was made');
  assert.deepEqual(j.outputs(), ['result.md']);
});

test('a 429 on the repo request gives GITHUB_BUSY_NOTE, exit 1, no model call', async (t) => {
  const j = await job(t, { respond: () => ({ status: 429, body: { message: 'slow down' } }) });
  assert.equal(await runToEnd(j.args), 1);
  assert.equal(result(j), GITHUB_BUSY_NOTE);
  assert.equal(j.claude.calls.length, 0);
});

test('a crash leaves CRASH_NOTE with none of the error text, and the stack in the log', async (t) => {
  const j = await job(t, {
    setupOptions: {
      wrapMcp: (real) => ({
        call: async (name, args) => {
          if (name === 'write_file' && /front\.json$/.test(args.path)) throw new Error('secret-path-and-text');
          return real.call(name, args);
        },
      }),
    },
  });
  assert.equal(await runToEnd(j.args), 1);
  assert.equal(result(j), CRASH_NOTE);
  assert.ok(!result(j).includes('secret-path-and-text'));
  assert.ok(j.log.some((l) => l.includes('secret-path-and-text')));
});

test('no progress message holds a word of the request', async (t) => {
  const j = await job(t, { request: `Zanzibar quokka ${LINK} marmalade` });
  await runJob(j.args);
  for (const m of j.progress()) {
    assert.ok(PHRASES.includes(m), m);
    assert.ok(m.length <= 80);
    assert.ok(!/zanzibar|quokka|marmalade|tiny-shop/i.test(m));
  }
});

test('a refused progress line does not end the job', async (t) => {
  const j = await job(t, {
    setupOptions: { wrapMcp: (real) => ({ call: async (name, args) => (name === 'progress' ? { text: 'too many', isError: true } : real.call(name, args)) }) },
  });
  assert.deepEqual(await runJob(j.args), { ok: true });
});

test('a failed check script still ends ok when the five files are on disk', async (t) => {
  const j = await job(t, {
    setupOptions: {
      wrapMcp: (real) => ({
        call: async (name, args) => (name === 'run_command' && /check-outputs/.test(args.command) ? { text: JSON.stringify({ exit_code: 1, stdout: '', stderr: 'x' }), isError: false } : real.call(name, args)),
      }),
    },
  });
  assert.deepEqual(await runJob(j.args), { ok: true });
  assert.match(result(j), /FAIL/);
  assert.ok(existsSync(j.out('map.html')));
});

test('the check script is run by its full path, quoted, with a timeout under 300 s', async (t) => {
  const j = await job(t);
  await runJob(j.args);
  const run = j.server.calls.filter((c) => c.name === 'run_command').find((c) => /check-outputs/.test(c.args.command));
  assert.ok(run.args.command.includes(`"${join(AGENT, 'scripts', 'check-outputs.mjs')}"`));
  assert.ok(run.args.timeout_seconds > 0 && run.args.timeout_seconds < 300);
});

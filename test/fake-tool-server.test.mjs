// The local stand-in for Starwish's tool server: Starwish's limits and answer shapes, and each tool program
// started with only the credentials it declares. Offline: everything listens on this machine only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFakeToolServer } from '../local/fake-tool-server.mjs';
import { createMcpClient, readText } from '../lib/mcp.mjs';
import { jobPaths, toolPaths } from '../lib/paths.mjs';

// A tool that prints its arguments and the names of the variables it can see.
const ECHO = `#!/usr/bin/env node
const names = Object.keys(process.env).filter((k) => /KEY|TOKEN|PLAN|HOME/.test(k) && !k.startsWith('__')).sort();
console.log(JSON.stringify({ argv: process.argv.slice(2), env: names, a: process.env.A_KEY ?? null }));
`;

const YAML = `harness:
  run: node agent.mjs
  credentials:
    HARNESS_KEY: { hosts: [example.com] }
tools:
  - name: tool-a
    run: ./tools/echo
    credentials:
      A_KEY: { hosts: [a.example.com] }
    actions:
      - name: look
        description: Look something up
        args: ["look", "--q", "{text}", "{extra}"]
  - name: tool-b
    run: ./tools/echo
    credentials:
      B_KEY: { hosts: [b.example.com] }
  - name: claude-tool
    run: ./tools/echo
    credentials:
      JUDGE_KEY: { hosts: [api.anthropic.com], header: "x-api-key: {value}" }
  - name: broken
    run: ./tools/broken
    credentials:
      A_KEY: { hosts: [a.example.com] }
`;

// The real lib/paths.mjs, for the scripts the tests write into their own agent folder.
const PATHS_LIB = new URL('../lib/paths.mjs', import.meta.url).href;

const KEYS = { HARNESS_KEY: 'harness-value', A_KEY: 'value-of-a', B_KEY: 'value-of-b', JUDGE_KEY: 'value-of-judge', UNDECLARED_KEY: 'value-of-none' };
const PLAN = { AGENT_CLAUDE_PLAN: '1', HOME: '/h', CLAUDE_CODE_OAUTH_TOKEN: 'plan-token' };

/** A job folder and an agent folder of our own, a running server on them and a client for it. */
async function start(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const job = join(root, 'job');
  const agent = join(root, 'agent');
  for (const d of ['input', 'work', 'output', 'tool-output']) mkdirSync(join(job, d), { recursive: true });
  mkdirSync(join(agent, 'tools'), { recursive: true });
  writeFileSync(join(agent, 'agent.yaml'), options.yaml ?? YAML);
  const scripts = { echo: ECHO, broken: '#!/bin/sh\necho "fetch failed" >&2\necho "sent value-of-a" >&2\necho "Authorization: Bearer abc" >&2\nfor i in 1 2 3 4 5 6 7 8; do echo "at frame $i" >&2; done\nexit 4\n' };
  for (const [name, script] of Object.entries(scripts)) {
    writeFileSync(join(agent, 'tools', name), script);
    chmodSync(join(agent, 'tools', name), 0o755);
  }
  const paths = jobPaths({ AGENT_JOB_ROOT: job, AGENT_ROOT: agent });
  const log = [];
  const server = await startFakeToolServer({ paths, keys: KEYS, planEnv: PLAN, toolLog: (l) => log.push(l), tools: options.tools });
  t.after(() => server.close());
  const mcp = createMcpClient({ url: server.url, token: server.token });
  await mcp.init();
  return { mcp, server, paths, log };
}

const stdoutOf = (answer) => JSON.parse(answer.text.split('\n').find((l) => l.startsWith('{')));
const jsonOf = (answer) => JSON.parse(answer.text);

test('read_file refuses more than 2000 lines', async (t) => {
  const { mcp, paths } = await start(t);
  const file = join(paths.work, 'long.txt');
  const lines = Array.from({ length: 4500 }, (_, i) => `line ${i + 1}`);
  writeFileSync(file, `${lines.join('\n')}\n`);
  const refused = await mcp.call('read_file', { path: file, max_lines: 2001 });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /2000/);
  const first = jsonOf(await mcp.call('read_file', { path: file }));
  assert.equal(first.total_lines, 4500);
  assert.equal(first.truncated, true);
  assert.equal(first.text.split('\n').length, 2000);
  assert.equal(await readText(mcp, file), lines.join('\n'));
});

test('a declared tool gets only its own credential', async (t) => {
  const { mcp } = await start(t);
  const a = stdoutOf(await mcp.call('tool-a', { action: 'look', params: { text: 't', extra: 'e' } }));
  assert.deepEqual(a.env, ['A_KEY']);
  assert.equal(a.a, 'value-of-a');
  const b = stdoutOf(await mcp.call('tool-b', { args: [] }));
  assert.deepEqual(b.env, ['B_KEY']);
});

test('the plan login reaches only a program that declares an Anthropic credential, and never its key', async (t) => {
  const { mcp } = await start(t);
  const seen = stdoutOf(await mcp.call('claude-tool', { args: [] }));
  assert.deepEqual(seen.env, ['AGENT_CLAUDE_PLAN', 'CLAUDE_CODE_OAUTH_TOKEN', 'HOME']);
});

test('without the plan, an Anthropic credential is handed over like any other', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agent-tools-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'tools'));
  writeFileSync(join(root, 'agent.yaml'), YAML);
  writeFileSync(join(root, 'tools', 'echo'), ECHO);
  chmodSync(join(root, 'tools', 'echo'), 0o755);
  const server = await startFakeToolServer({ paths: jobPaths({ AGENT_JOB_ROOT: root, AGENT_ROOT: root }), keys: KEYS });
  t.after(() => server.close());
  const mcp = createMcpClient({ url: server.url, token: server.token });
  await mcp.init();
  assert.deepEqual(stdoutOf(await mcp.call('claude-tool', { args: [] })).env, ['JUDGE_KEY']);
});

test('an action fills its placeholders, each one whole argument; any-args tools take a list', async (t) => {
  const { mcp, paths } = await start(t);
  const answer = await mcp.call('tool-a', { action: 'look', params: { text: 'two words; "quoted" $HOME' } });
  assert.deepEqual(stdoutOf(answer).argv, ['look', '--q', 'two words; "quoted" $HOME', '']);
  assert.match(answer.text, /^tool-a exited with code 0\.\n\nstdout:\n\{/);
  assert.match(answer.text, /\n\nFiles it wrote, now in the workspace VM:\n/);
  assert.deepEqual(stdoutOf(await mcp.call('tool-b', { args: ['x', 'y z'] })).argv, ['x', 'y z']);
  assert.equal((await mcp.call('tool-a', { action: 'nope' })).isError, true);
  assert.equal((await mcp.call('tool-a', { action: 'look', params: { other: '1' } })).isError, true);
  const names = (await mcp.listTools()).map((tool) => tool.name);
  assert.deepEqual(names, ['run_command', 'read_file', 'write_file', 'edit_file', 'fetch', 'progress', 'tool-a', 'tool-b', 'claude-tool', 'broken']);
  assert.ok(!existsSync(join(paths.toolOutput, 'c3')), 'a refused call runs nothing');
});

test('each tool call writes into its own folder, and the answer lists its files', async (t) => {
  const { mcp, paths } = await start(t, {
    tools: { 'tool-a': async ({ params, outDir }) => { writeFileSync(join(outDir, 'out.txt'), params.text); return { code: 0, stdout: '{}' }; } },
  });
  const one = await mcp.call('tool-a', { action: 'look', params: { text: '1' } });
  const two = await mcp.call('tool-a', { action: 'look', params: { text: '2' } });
  assert.ok(one.text.split('\n').includes(join(paths.toolOutput, 'c1', 'out.txt')));
  assert.ok(two.text.split('\n').includes(join(paths.toolOutput, 'c2', 'out.txt')));
  assert.equal(readFileSync(join(paths.toolOutput, 'c2', 'out.txt'), 'utf8'), '2');
});

test('a failed tool leaves its first error lines in the log, with every line that may hold a key cut', async (t) => {
  const { mcp, log } = await start(t);
  const answer = await mcp.call('broken', { args: [] });
  assert.match(answer.text, /^broken exited with code 4\./);
  const all = log.join('\n');
  assert.match(all, /broken exited with code 4/);
  assert.match(all, /fetch failed/);
  assert.doesNotMatch(all, /value-of-a|Bearer abc/);
  assert.match(all, /\(line cut: it may hold a key\)/);
  assert.doesNotMatch(all, /frame 8/);
});

test('run_command runs in the job folder with no key, and reports a failure in its answer', async (t) => {
  const { mcp, paths } = await start(t);
  const answer = await mcp.call('run_command', { command: 'pwd; env | grep -c -e _KEY -e TOKEN -e AGENT_CLAUDE_PLAN; exit 3' });
  assert.equal(answer.isError, false);
  const r = jsonOf(answer);
  assert.equal(r.exit_code, 3);
  assert.equal(r.timed_out, false);
  assert.equal(r.stdout.trim().split('\n').at(-1), '0');
  assert.ok(r.stdout.split('\n')[0].endsWith(paths.job.split('/').slice(-2).join('/')));
});

test('a character whose bytes come in two pieces is read whole', async (t) => {
  const { mcp, paths } = await start(t);
  const script = join(paths.job, 'work', 'split.mjs');
  // Each stream gets the first byte of an "é" and, once that has been read, the rest.
  writeFileSync(script, `
    const bytes = Buffer.from('caf\\u00e9!');
    const both = (part) => { process.stdout.write(part); process.stderr.write(part); };
    both(bytes.subarray(0, 4));
    setTimeout(() => both(bytes.subarray(4)), 200);
  `);
  const { stdout, stderr } = jsonOf(await mcp.call('run_command', { command: `"${process.execPath}" work/split.mjs` }));
  assert.deepEqual({ stdout, stderr }, { stdout: 'caf\u00e9!', stderr: 'caf\u00e9!' });
});

test('a script under run_command finds the local job and agent folders', async (t) => {
  const { mcp, paths } = await start(t);
  const script = join(paths.agent, 'tools', 'where.mjs');
  writeFileSync(script, `import { jobPaths } from '${PATHS_LIB}';\nconsole.log(JSON.stringify(jobPaths()));\n`);
  const where = async (env) => JSON.parse(jsonOf(await mcp.call('run_command', { command: `node "${script}"`, env })).stdout);
  assert.deepEqual(await where(), paths);
  const own = await where({ AGENT_JOB_ROOT: '/elsewhere' });
  assert.equal(own.job, '/elsewhere');
  assert.equal(own.agent, paths.agent);
});

test('a tool program finds the job files and its output folder, and nothing of /job', async (t) => {
  const { mcp, paths } = await start(t, { yaml: 'tools:\n  - name: where\n    run: ./tools/where.mjs\n' });
  const program = join(paths.agent, 'tools', 'where.mjs');
  writeFileSync(program, `#!/usr/bin/env node
import { toolPaths } from '${PATHS_LIB}';
const { AGENT_JOB_ROOT = null, AGENT_ROOT = null, STARWISH_OUTPUT_DIR } = process.env;
console.log(JSON.stringify({ ...toolPaths(), AGENT_JOB_ROOT, AGENT_ROOT, STARWISH_OUTPUT_DIR }));
`);
  chmodSync(program, 0o755);
  const outDir = join(paths.toolOutput, 'c1');
  assert.deepEqual(stdoutOf(await mcp.call('where', { args: [] })), { files: paths.job, output: outDir, AGENT_JOB_ROOT: null, AGENT_ROOT: null, STARWISH_OUTPUT_DIR: outDir });
  assert.deepEqual(toolPaths({}), { files: '/job/files', output: undefined });
});

test('a tool whose run is a command line is refused by name', async (t) => {
  await assert.rejects(start(t, { yaml: 'tools:\n  - name: x\n    run: node tools/x.mjs\n' }), {
    message: 'tools.x.run must be ./path or a program name, not a command line: node tools/x.mjs',
  });
});

test('a Starwish or gh sign-out set on the run holds for every program it starts', async (t) => {
  const before = { ...process.env };
  t.after(() => {
    for (const name of ['STARWISH_PROFILE', 'GH_CONFIG_DIR']) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  });
  process.env.STARWISH_PROFILE = 'signed-out';
  process.env.GH_CONFIG_DIR = '/nowhere';
  const { mcp, paths } = await start(t);
  const r = jsonOf(await mcp.call('run_command', { command: 'echo "$STARWISH_PROFILE $GH_CONFIG_DIR"' }));
  assert.equal(r.stdout, 'signed-out /nowhere\n');
  writeFileSync(join(paths.agent, 'tools', 'echo'), '#!/bin/sh\necho "$STARWISH_PROFILE $GH_CONFIG_DIR"\n');
  assert.match((await mcp.call('tool-b', { args: [] })).text, /stdout:\nsigned-out \/nowhere\n/);
});

test('write_file and edit_file write inside the job, and edit_file wants one match', async (t) => {
  const { mcp, paths } = await start(t);
  const file = join(paths.output, 'sub', 'a.txt');
  assert.deepEqual(jsonOf(await mcp.call('write_file', { path: file, content: 'one two two\n' })), { bytes_written: 12, path: file });
  assert.equal((await mcp.call('edit_file', { path: file, old_string: 'two', new_string: '2' })).isError, true);
  assert.equal((await mcp.call('edit_file', { path: file, old_string: 'three', new_string: '3' })).isError, true);
  assert.equal((await mcp.call('edit_file', { path: file, old_string: 'one', new_string: '$& 1' })).isError, false);
  assert.equal((await mcp.call('edit_file', { path: file, old_string: 'two', new_string: '2', replace_all: true })).isError, false);
  assert.equal(readFileSync(file, 'utf8'), '$& 1 2 2\n');
  // A relative path is taken from the job folder, where run_command also starts.
  await mcp.call('write_file', { path: 'work/run.sh', content: Buffer.from('#!/bin/sh\n').toString('base64'), encoding: 'base64', executable: true });
  assert.equal(readFileSync(join(paths.work, 'run.sh'), 'utf8'), '#!/bin/sh\n');
  assert.ok(statSync(join(paths.work, 'run.sh')).mode & 0o111);
});

test('read_file marks a binary file, and a missing one is an error', async (t) => {
  const { mcp, paths } = await start(t);
  writeFileSync(join(paths.work, 'b.bin'), Buffer.from([1, 0, 2]));
  const f = jsonOf(await mcp.call('read_file', { path: 'work/b.bin' }));
  assert.equal(f.binary, true);
  assert.equal(f.size_bytes, 3);
  assert.equal((await mcp.call('read_file', { path: 'work/none' })).isError, true);
});

test('fetch answers with the status and body, or saves the whole body to a file', async (t) => {
  const { mcp, paths } = await start(t);
  const long = 'x'.repeat(100_000);
  const web = http.createServer((req, res) => {
    res.writeHead(req.method === 'POST' ? 201 : 200, { 'content-type': 'text/plain' });
    res.end(req.url === '/long' ? long : `${req.method} ${req.headers['x-ask'] ?? ''}`);
  });
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
  t.after(() => web.close());
  const url = `http://127.0.0.1:${web.address().port}`;
  const posted = jsonOf(await mcp.call('fetch', { url, method: 'POST', headers: { 'x-ask': 'hi' }, body: 'b' }));
  assert.equal(posted.status, 201);
  assert.equal(posted.body, 'POST hi');
  const cut = jsonOf(await mcp.call('fetch', { url: `${url}/long` }));
  assert.equal(cut.truncated, true);
  assert.ok(cut.body.length < long.length);
  assert.equal(readFileSync(cut.saved_to, 'utf8'), long);
  const saved = jsonOf(await mcp.call('fetch', { url: `${url}/long`, save_to: 'work/page.txt' }));
  assert.equal(saved.saved_to, join(paths.work, 'page.txt'));
  assert.equal(readFileSync(saved.saved_to, 'utf8'), long);
  assert.equal((await mcp.call('fetch', { url: 'file:///etc/hosts' })).isError, true);
});

test('progress is answered, and a wrong token or an unknown tool is refused', async (t) => {
  const { mcp, server } = await start(t);
  assert.equal((await mcp.call('progress', { message: 'Working' })).isError, false);
  await assert.rejects(mcp.call('no-such-tool', {}), /unknown tool/);
  await assert.rejects(createMcpClient({ url: server.url, token: 'wrong' }).init(), /401/);
});

test('credentials written as a list are refused plainly', async (t) => {
  await assert.rejects(start(t, { yaml: 'tools:\n  - name: t\n    run: ./tools/echo\n    credentials: [A_KEY]\n' }), /NAME: \{ hosts/);
});

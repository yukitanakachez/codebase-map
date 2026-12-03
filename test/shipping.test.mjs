// What ships around the code: agent.yaml, the ignore files, README, LICENSE, package.json. Offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
const yamlText = read('agent.yaml');
const agent = YAML.parse(yamlText);

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

test('agent.yaml parses and has no merge key or tag', () => {
  assert.equal(agent.name, 'codebase-map');
  assert.ok(!yamlText.includes('<<'));
  assert.ok(!/(^|\s)![A-Za-z!]/m.test(yamlText.replace(/#.*$/gm, '')), 'no YAML tag');
  assert.equal(agent.harness.run, 'node agent.mjs');
  assert.equal(agent.harness.install, 'npm ci --omit=dev');
  assert.equal(agent.workspace.install, 'npm ci --omit=dev');
});

test('the credentials are exactly the two, under harness.credentials', () => {
  assert.deepEqual(agent.harness.credentials, {
    ANTHROPIC_API_KEY: { hosts: ['api.anthropic.com'], header: 'Authorization: Bearer {value}' },
    GITHUB_TOKEN: { hosts: ['api.github.com'], header: 'Authorization: Bearer {value}' },
  });
  assert.deepEqual(agent.tools, []);
  assert.ok(!('credentials' in (agent.workspace ?? {})));
  assert.ok(!('gpu' in (agent.workspace ?? {})) && !/gpu/i.test(yamlText.replace(/#.*$/gm, '')));
});

test('price and max_response_time are TODO until priced; no listing fields', () => {
  // Chosen last, from measured runs: TODO until the price stage sets them.
  assert.ok(agent.price === 'TODO' || (Number.isInteger(agent.price) && agent.price > 0), `price ${agent.price}`);
  assert.ok(agent.max_response_time === 'TODO' || /^[1-9][0-9]*[smh]$/.test(agent.max_response_time),
    `max_response_time ${agent.max_response_time}`);
  for (const k of ['category', 'audience', 'summary']) assert.ok(!(k in agent), k);
});

test('2 or 3 publish tests, each with name, request and must; inputs exist outside test/', () => {
  const tests = agent.tests;
  assert.ok(tests.length >= 2 && tests.length <= 3);
  for (const x of tests) for (const k of ['name', 'request', 'must']) assert.ok(typeof x[k] === 'string' && x[k].trim() !== '', k);
  assert.equal(new Set(tests.map((x) => x.name)).size, tests.length);
  assert.equal(new Set(tests.map((x) => x.request)).size, tests.length);
  for (const x of tests.filter((y) => y.input)) {
    const p = resolve(ROOT, x.input);
    assert.ok(existsSync(p) && statSync(p).isFile(), x.input);
    assert.ok(!relative(ROOT, p).startsWith('test'), 'input must not be under test/');
  }
});

test('outputs: result.md is the only required file', () => {
  const files = agent.outputs.files;
  assert.deepEqual(files.filter((f) => f.required).map((f) => f.name), ['result.md']);
  assert.deepEqual(files.map((f) => f.name).sort(), ['README-snippet.md', 'architecture.mmd', 'map.html', 'map.json', 'poster.png', 'poster.svg', 'result.md']);
});

test('inputs.params allows only repo, with a pattern that fits repo links', () => {
  const p = agent.inputs.params;
  assert.deepEqual(Object.keys(p.properties), ['repo']);
  assert.equal(p.additionalProperties, false);
  const re = new RegExp(p.properties.repo.pattern);
  for (const ok of ['https://github.com/expressjs/express', 'gin-gonic/gin', 'github.com/pallets/click.git']) assert.ok(re.test(ok), ok);
  assert.ok(!re.test('not a repo'));
});

test('inputs.files accepts text files, optional, up to the 20 the job reads', () => {
  const f = agent.inputs.files;
  assert.ok(Array.isArray(f) && f.length === 1, 'inputs.files declared');
  assert.ok(f[0].accept.includes('text/plain') && f[0].accept.includes('text/markdown'));
  assert.ok(f[0].accept.every((t) => t.startsWith('text/') || t === 'application/json'));
  assert.ok(!f[0].min_count);
  assert.equal(f[0].max_count, 20);
});

test('every file in dev-requests.json and local-inputs.json is a type inputs.files accepts', () => {
  const ok = agent.inputs.files[0].accept;
  const mime = { '.txt': 'text/plain', '.md': 'text/markdown' };
  for (const f of ['dev-requests.json', 'local-inputs.json']) {
    for (const r of JSON.parse(read(f))) {
      if ((r.files ?? []).length) assert.ok(r.files.length <= 20);
      for (const file of r.files ?? []) assert.ok(ok.includes(mime[file.slice(file.lastIndexOf('.'))]), file);
    }
  }
});

test('package.json: no type, exact versions', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!('type' in pkg));
  for (const group of ['dependencies', 'devDependencies']) {
    for (const [n, v] of Object.entries(pkg[group] ?? {})) assert.match(v, /^\d+\.\d+\.\d+$/, `${n} ${v}`);
  }
});

test('ignore files keep the required lines and do not match what the job needs', () => {
  const gi = read('.gitignore').split(/\r?\n/);
  const si = read('.starwishignore').split(/\r?\n/);
  for (const l of ['node_modules/', '.env']) assert.ok(gi.includes(l) && si.includes(l), l);
  assert.ok(si.includes('.git/'));
  for (const f of [gi, si]) {
    for (const l of f.filter((x) => x.trim() && !x.startsWith('#'))) {
      const bare = l.replace(/^\//, '').replace(/\/$/, '');
      for (const need of ['agent.mjs', 'lib', 'scripts', 'samples', 'package.json', 'package-lock.json', 'LICENSE']) {
        assert.notEqual(bare, need, `${l} would drop ${need}`);
      }
    }
  }
  for (const l of si.filter((x) => /^[A-Za-z]+\/$/.test(x))) assert.ok(['node_modules/'].includes(l) || ['__pycache__/'].includes(l), `top-level folder pattern ${l} needs a leading slash`);
  for (const l of ['/local/', '/test/']) assert.ok(si.includes(l), l);
});

test('README is complete', () => {
  const md = read('README.md');
  assert.ok(!/TODO/.test(md));
  for (const w of ['GITHUB_TOKEN', 'node local/run-job.mjs --request-file request.json', 'CHROME_PATH', 'ANTHROPIC_API_KEY', 'claude -p', '40 files', '50 GitHub requests', 'codebase-map', 'Yuki Tanaka', 'EVIDENCE (read back']) {
    assert.ok(md.includes(w), w);
  }
  for (const m of md.matchAll(/^## .+\n+(.*)/gm)) assert.ok(m[1].trim() !== '', `empty heading ${m[0]}`);
});

test('LICENSE is MIT for Yuki Tanaka', () => {
  const l = read('LICENSE');
  assert.match(l, /MIT License/);
  assert.match(l, /Yuki Tanaka/);
});

test('no typed job paths and no build files read at run time', () => {
  const files = [...walk(join(ROOT, 'lib')), ...walk(join(ROOT, 'scripts')), join(ROOT, 'agent.mjs')];
  for (const f of files) {
    const text = readFileSync(f, 'utf8').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'); // comments may name the design
    const name = relative(ROOT, f);
    if (name !== 'lib/paths.mjs') assert.ok(!/['"`]\/(job|agent)\b/.test(text), `${name} types a job path`);
    assert.ok(!/DESIGN\.md|plan\.json|dev-requests\.json|local-inputs\.json/.test(text), `${name} names a build file`);
  }
});

test('the local runner dry-runs with a repo link', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'ship-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'request.json');
  writeFileSync(file, JSON.stringify({ request: 'Map https://github.com/expressjs/express' }));
  const r = spawnSync(process.execPath, ['local/run-job.mjs', '--request-file', file, '--dry-run'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Dry run/);
});

test('dev-requests.json and local-inputs.json are valid and their files exist', () => {
  for (const f of ['dev-requests.json', 'local-inputs.json']) {
    const list = JSON.parse(read(f));
    assert.ok(Array.isArray(list) && list.length > 0);
    for (const r of list) for (const file of r.files ?? []) assert.ok(existsSync(join(ROOT, file)), `${f}: ${file}`);
  }
});

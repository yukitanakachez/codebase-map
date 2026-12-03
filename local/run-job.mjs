// Runs one job on this machine: the stand-in tool server + the real harness program (agent.mjs).
// Usage: node local/run-job.mjs --request-file <file.json> [--api] [--dry-run]
// The file is { "request": "...", "params": {...}, "files": ["path", ...] }. A relative file path starts at the
// agent folder; each file lands in the job's input/ under its own name, as `starwish dev --file` does.
// By default the Claude calls run on the Claude plan login through `claude -p` (local/claude-plan-client.mjs), so
// no Anthropic key is used. --api uses API keys instead, as Starwish does; AGENT_CLAUDE_PLAN=1 keeps the plan.
// The keys are the credentials agent.yaml declares, taken from the environment first and .env.local second, and
// never printed. Each process gets only its own. The job runs in local-runs/<stamp>/job/; this program ends with
// the job's exit code, and its last line is LOCAL_RUN_DIR=<that folder>. --dry-run creates, calls and spends
// nothing.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialEnv, isAnthropic, readAgent, signOuts, startFakeToolServer } from './fake-tool-server.mjs';
import { findChrome } from './find-chrome.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const USAGE = 'Usage: node local/run-job.mjs --request-file <file.json> [--api] [--dry-run]';
// What `claude` needs to find the plan login.
const PLAN_VARIABLES = ['HOME', 'USER', 'TMPDIR', 'CLAUDE_CODE_OAUTH_TOKEN'];

function parseArgs(argv) {
  const a = { requestFile: null, api: false, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') a.dryRun = true;
    else if (argv[i] === '--api') a.api = true;
    else if (argv[i] === '--request-file' && argv[i + 1] != null) a.requestFile = argv[++i];
    else throw new Error(`unknown or incomplete argument "${argv[i]}".\n${USAGE}`);
  }
  if (!a.requestFile) throw new Error(USAGE);
  return a;
}

function readRequest(file) {
  const { request = '', params = {}, files = [] } = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(files)) throw new Error('"files" in the request file must be a list of paths');
  const inputs = files.map((f) => ({ name: basename(f), from: resolve(ROOT, f) }));
  for (const { from } of inputs) if (!existsSync(from) || !statSync(from).isFile()) throw new Error(`no input file at ${from}`);
  if (new Set(inputs.map((f) => f.name)).size !== inputs.length) throw new Error('two input files have the same name');
  return { request, params, inputs };
}

function loadEnvFile(file) {
  const out = {};
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const plan = process.env.AGENT_CLAUDE_PLAN === '1' || !args.api;
  const { request, params, inputs } = readRequest(args.requestFile);
  const agent = readAgent(ROOT);

  const file = loadEnvFile(join(ROOT, '.env.local'));
  const keys = {};
  const needed = new Set();
  const declared = [agent.harness, ...agent.tools.map((t) => t.credentials)].flatMap((credentials) => Object.entries(credentials));
  for (const [name, rules] of declared) {
    if (plan && isAnthropic(name, rules)) continue;
    if ((rules?.kind ?? 'key') === 'key') needed.add(name);
    const value = process.env[name] || file[name];
    if (value) keys[name] = value;
  }
  const missing = [...needed].filter((name) => !keys[name]);
  const claude = plan ? 'Claude calls: Claude plan login (claude -p)' : 'Claude calls: API keys';

  if (args.dryRun) {
    console.log('Dry run: nothing is created, called or spent.');
    console.log(claude);
    console.log(`Request: ${JSON.stringify(request)}; params: ${JSON.stringify(params)}; files: ${inputs.map((f) => f.name).join(', ') || 'none'}`);
    console.log(`Keys: ${[...needed].map((name) => `${name} ${keys[name] ? 'there' : 'MISSING'}`).join(', ') || 'none needed'}`);
    return;
  }
  if (missing.length) throw new Error(`Missing keys: ${missing.join(', ')}. Set them in the environment or in .env.local.`);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const job = join(ROOT, 'local-runs', stamp, 'job');
  for (const d of ['input', 'work', 'output', 'tool-output']) mkdirSync(join(job, d), { recursive: true });
  for (const { name, from } of inputs) copyFileSync(from, join(job, 'input', name));
  const requestFile = join(job, 'request.json');
  writeFileSync(requestFile, JSON.stringify({ job_id: `local-${stamp}`, listing_version: null, params, price: 0, request }, null, 2));
  const paths = { job, agent: ROOT, toolOutput: join(job, 'tool-output') };

  const planEnv = plan
    ? { AGENT_CLAUDE_PLAN: '1', ...Object.fromEntries(PLAN_VARIABLES.filter((k) => process.env[k]).map((k) => [k, process.env[k]])) }
    : null;
  const chrome = findChrome();
  console.log(claude);
  const server = await startFakeToolServer({
    paths,
    keys,
    planEnv,
    commandEnv: chrome ? { CHROME_PATH: chrome } : {},
    toolLog: (line) => console.error(line),
  });
  console.log(`Local job folder: ${job}`);
  const child = spawn(process.execPath, [join(ROOT, 'agent.mjs')], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...signOuts(),
      ...credentialEnv(agent.harness, keys, planEnv),
      STARWISH_MCP_URL: server.url,
      STARWISH_MCP_TOKEN: server.token,
      STARWISH_REQUEST_FILE: requestFile,
      AGENT_JOB_ROOT: job,
      AGENT_ROOT: ROOT,
    },
  });
  // Passed through, noting how it ended: the last line below must stand on its own.
  let ended = '\n';
  child.stdout.on('data', (d) => { process.stdout.write(d); ended = String(d).at(-1); });
  const code = await new Promise((done) => child.on('close', done));
  await server.close();
  if (ended !== '\n') process.stdout.write('\n');
  console.log(`agent.mjs exited with code ${code}. Output: ${join(job, 'output')}`);
  console.log(`LOCAL_RUN_DIR=${job}`);
  process.exitCode = code ?? 1;
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; });

// A stand-in for Starwish's tool server, for local runs and tests. It speaks the same JSON-RPC over HTTP
// (initialize with a session header, notifications answered 202, tools/list, tools/call) and serves run_command,
// read_file, write_file, edit_file, fetch and progress against the local job folder, plus every program under
// `tools:` in agent.yaml, each with only the credentials it declares. Code finds its folders as on Starwish
// (lib/paths.mjs): run_command gets AGENT_JOB_ROOT and AGENT_ROOT, a tool's program only AGENT_JOB_FILES.
// The answers of run_command, read_file, write_file and a tool with actions are shaped as seen on Starwish.
// The answers of edit_file and fetch, and the arguments of an any-args tool, have not been seen there: check
// them on a dev run before relying on them. The browser tool is not here.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { parse } from 'yaml';

const READ_MAX_LINES = 2000;
const FETCH_INLINE_CHARS = 20_000;
const STDERR_LINES = 5;
const BUILT_IN = ['run_command', 'read_file', 'write_file', 'edit_file', 'fetch', 'progress'];

const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });
const jsonResult = (value) => textResult(JSON.stringify(value));

/**
 * agent.yaml's credentials by owner: { harness: { NAME: rules }, tools: [{ name, run, actions, credentials }] }.
 * Throws on credentials written as a list, and on a tool whose run is a command line.
 */
export function readAgent(agentDir) {
  const doc = parse(readFileSync(join(agentDir, 'agent.yaml'), 'utf8')) ?? {};
  const declared = (credentials, owner) => {
    if (Array.isArray(credentials)) throw new Error(`agent.yaml: write the credentials of ${owner} as NAME: { hosts: [...] }, not as a list`);
    return credentials ?? {};
  };
  const tools = doc.tools ?? [];
  // Starwish takes ./path or a program's name alone.
  for (const t of tools) {
    if (/\s/.test(t.run)) throw new Error(`tools.${t.name}.run must be ./path or a program name, not a command line: ${t.run}`);
  }
  return {
    harness: declared(doc.harness?.credentials, 'harness'),
    tools: tools.map((t) => ({ ...t, credentials: declared(t.credentials, t.name) })),
  };
}

export const isAnthropic = (name, rules) => /ANTHROPIC/.test(name) || Boolean(rules?.hosts?.includes('api.anthropic.com'));

// A run may be signed out of Starwish and gh, to keep an agent's own code off those accounts. Every program
// started here stays signed out.
export const signOuts = () => Object.fromEntries(['STARWISH_PROFILE', 'GH_CONFIG_DIR'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

/**
 * The variables a program that declares these credentials gets: its own keys and nothing else. With planEnv (a
 * run on the Claude plan), a program that declares an Anthropic credential gets the plan login in its place.
 */
export function credentialEnv(credentials, keys, planEnv) {
  const env = {};
  for (const [name, rules] of Object.entries(credentials)) {
    if (planEnv && isAnthropic(name, rules)) Object.assign(env, planEnv);
    else if (keys[name] !== undefined) env[name] = keys[name];
  }
  return env;
}

/** Runs a program: `bash -c command` when given a string, else [file, ...args] with no shell. */
function exec(command, { cwd, env, stdin, timeout }) {
  return new Promise((done) => {
    const [file, ...args] = typeof command === 'string' ? ['bash', '-c', command] : command;
    const child = spawn(file, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    let timed_out = false;
    const started = Date.now();
    const timer = timeout ? setTimeout(() => { timed_out = true; child.kill('SIGKILL'); }, timeout * 1000) : null;
    // One stream of UTF-8 each: a character can be split between two chunks.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => { stderr += `${e.message}\n`; });
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ duration_ms: Date.now() - started, exit_code: code ?? 1, stderr, stdout, timed_out });
    });
    child.stdin.on('error', () => {}); // a program that exits without reading its input
    child.stdin.end(stdin ?? '');
  });
}

/** A tool call's argument list, or a string saying why the call is refused. */
function toolArgs(tool, call) {
  if (!tool.actions) {
    const args = call.args ?? [];
    return Array.isArray(args) ? args.map(String) : `${tool.name} takes args as a list`;
  }
  const action = tool.actions.find((a) => a.name === call.action);
  if (!action) return `${tool.name} has no action "${call.action}"`;
  const params = call.params ?? {};
  const placeholder = /\{([A-Za-z0-9_-]+)\}/g;
  const wanted = (action.args ?? []).flatMap((a) => [...String(a).matchAll(placeholder)].map((m) => m[1]));
  const unknown = Object.keys(params).filter((k) => !wanted.includes(k));
  if (unknown.length) return `${tool.name} ${action.name} takes no ${unknown.join(', ')}`;
  // Each element stays one argument, whatever the value holds.
  return (action.args ?? []).map((a) => String(a).replace(placeholder, (_, k) => String(params[k] ?? '')));
}

// A tool's stderr lines for the run log: its own marked lines always, and the first few of the rest when it
// failed. A line that holds one of its secrets, or looks like an auth header, is cut.
function logTool(name, r, secrets, log) {
  const marked = (l) => l.startsWith('[claude plan]') || l.startsWith(`[${name}]`);
  const safe = (l) => (/Key |Bearer /.test(l) || secrets.some((s) => l.includes(s)) ? '(line cut: it may hold a key)' : l);
  const lines = r.stderr.split('\n').filter((l) => l.trim());
  for (const l of lines.filter(marked)) log(safe(l));
  if (r.exit_code === 0) return;
  const rest = lines.filter((l) => !marked(l)).slice(0, STDERR_LINES);
  log(`${name} exited with code ${r.exit_code}${rest.length ? '; its stderr began:' : ' and wrote nothing to stderr'}`);
  for (const l of rest) log(`  ${safe(l)}`);
}

/** The real program of one agent.yaml tool, as a function of one call. */
function programTool(tool, { paths, keys, planEnv, log }) {
  const program = String(tool.run).includes('/') ? resolve(paths.agent, tool.run) : tool.run;
  return async ({ args, outDir }) => {
    // The job folder stands for /job/files. No AGENT_JOB_ROOT or AGENT_ROOT: Starwish gives a tool neither.
    const env = { PATH: process.env.PATH, ...signOuts(), ...credentialEnv(tool.credentials, keys, planEnv), AGENT_JOB_FILES: paths.job, STARWISH_OUTPUT_DIR: outDir };
    const r = await exec([program, ...args], { cwd: outDir, env });
    const secrets = [...Object.keys(tool.credentials).map((k) => env[k]), env.CLAUDE_CODE_OAUTH_TOKEN].filter(Boolean);
    logTool(tool.name, r, secrets, log);
    return { code: r.exit_code, stdout: r.stdout };
  };
}

/**
 * paths: jobPaths(). keys: { NAME: value }; each program gets only those it declares. planEnv: the Claude plan
 * login's variables, or null to use Anthropic keys. commandEnv: extra environment for run_command. toolLog: gets
 * the tools' log lines. tools (tests): { name: async ({ action, params, args, outDir }) -> { code, stdout } },
 * each in place of that agent.yaml tool's program.
 */
export async function startFakeToolServer({ paths, keys = {}, planEnv = null, commandEnv = {}, toolLog = () => {}, tools = {}, port = 0 }) {
  const token = randomBytes(8).toString('hex');
  const sessionId = randomBytes(8).toString('hex');
  const declared = readAgent(paths.agent).tools;
  const calls = [];
  let toolCalls = 0;
  let fetched = 0;

  const names = [...new Set([...BUILT_IN, ...declared.map((t) => t.name), ...Object.keys(tools)])];
  const descriptors = names.map((name) => ({ name, inputSchema: { type: 'object' } }));
  // A relative path starts where run_command does, in the job folder.
  const at = (path) => resolve(paths.job, path);

  const builtIn = {
    progress: () => textResult('ok'),
    write_file: (args) => {
      const path = at(args.path);
      mkdirSync(dirname(path), { recursive: true });
      const data = args.encoding === 'base64' ? Buffer.from(args.content, 'base64') : args.content;
      writeFileSync(path, data);
      if (args.executable) chmodSync(path, 0o755);
      return jsonResult({ bytes_written: Buffer.byteLength(data), path: args.path });
    },
    read_file: (args) => {
      // Like Starwish: at most 2,000 lines a call, paged with start_line (1-based).
      const max = args.max_lines ?? READ_MAX_LINES;
      if (max > READ_MAX_LINES) return textResult(`max_lines ${max} is over READ_FILE_MAX_LINES (${READ_MAX_LINES})`, true);
      try {
        const bytes = readFileSync(at(args.path));
        const binary = bytes.includes(0);
        const all = binary ? [] : bytes.toString('utf8').replace(/\n$/, '').split('\n');
        const start = args.start_line ?? 1;
        const page = all.slice(start - 1, start - 1 + max);
        return jsonResult({ binary, path: args.path, size_bytes: bytes.length, start_line: start, text: page.join('\n'), total_lines: all.length, truncated: start - 1 + page.length < all.length });
      } catch (e) {
        return textResult(`could not read ${args.path}: ${e.message}`, true);
      }
    },
    edit_file: (args) => {
      try {
        const parts = readFileSync(at(args.path), 'utf8').split(args.old_string);
        const found = parts.length - 1;
        if (!args.old_string || found === 0) return textResult(`old_string is not in ${args.path}`, true);
        if (found > 1 && !args.replace_all) return textResult(`old_string is in ${args.path} ${found} times; pass replace_all, or a longer old_string`, true);
        writeFileSync(at(args.path), parts.join(args.new_string));
        return jsonResult({ path: args.path, replacements: found });
      } catch (e) {
        return textResult(`could not edit ${args.path}: ${e.message}`, true);
      }
    },
    fetch: async (args) => {
      if (!/^https?:\/\//.test(args.url ?? '')) return textResult('url must start with http:// or https://', true);
      try {
        const res = await fetch(args.url, { method: args.method ?? 'GET', headers: args.headers, body: args.body });
        const bytes = Buffer.from(await res.arrayBuffer());
        const text = bytes.toString('utf8');
        const long = !args.save_to && text.length > FETCH_INLINE_CHARS;
        const saved = args.save_to ? at(args.save_to) : long ? join(paths.toolOutput, `fetch-${++fetched}`) : null;
        if (saved) {
          mkdirSync(dirname(saved), { recursive: true });
          writeFileSync(saved, bytes);
        }
        return jsonResult({
          status: res.status,
          headers: Object.fromEntries(res.headers),
          size_bytes: bytes.length,
          ...(args.save_to ? {} : { body: text.slice(0, FETCH_INLINE_CHARS), truncated: long }),
          ...(saved ? { saved_to: saved } : {}),
        });
      } catch (e) {
        return textResult(`could not fetch ${args.url}: ${e.cause?.message ?? e.message}`, true);
      }
    },
    run_command: async (args) => jsonResult(await exec(args.command, {
      cwd: at(args.cwd ?? '.'),
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...signOuts(), ...commandEnv, AGENT_JOB_ROOT: paths.job, AGENT_ROOT: paths.agent, ...(args.env ?? {}) },
      stdin: args.stdin,
      timeout: args.timeout_seconds,
    })),
  };

  async function callTool(name, args) {
    calls.push({ name, args: structuredClone(args) });
    if (Object.hasOwn(builtIn, name)) return builtIn[name](args);
    const tool = declared.find((t) => t.name === name);
    if (!tool && !Object.hasOwn(tools, name)) throw new Error(`unknown tool ${name}`);
    const stub = Object.hasOwn(tools, name) ? tools[name] : null;
    const argList = stub ? args.args : toolArgs(tool, args);
    if (typeof argList === 'string') return textResult(argList, true);
    const outDir = join(paths.toolOutput, `c${++toolCalls}`);
    mkdirSync(outDir, { recursive: true });
    const run = stub ?? programTool(tool, { paths, keys, planEnv, log: toolLog });
    const { code, stdout = '' } = await run({ action: args.action, params: args.params ?? {}, args: argList, outDir });
    const files = readdirSync(outDir).sort().map((f) => `${outDir}/${f}`);
    return textResult(`${name} exited with code ${code}.\n\nstdout:\n${stdout}\n\n\nFiles it wrote, now in the workspace VM:\n${files.join('\n')}\n`);
  }

  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      const json = (status, obj, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...extra }); res.end(JSON.stringify(obj)); };
      if (req.headers.authorization !== `Bearer ${token}`) return json(401, { error: 'bad token' });
      const msg = JSON.parse(body);
      if (msg.method === 'initialize') {
        return json(200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-starwish', version: '0' } } }, { 'mcp-session-id': sessionId });
      }
      if (req.headers['mcp-session-id'] !== sessionId) return json(400, { error: 'missing session' });
      if (msg.id === undefined) { res.writeHead(202); return res.end(); }
      try {
        if (msg.method === 'tools/list') return json(200, { jsonrpc: '2.0', id: msg.id, result: { tools: descriptors } });
        if (msg.method === 'tools/call') return json(200, { jsonrpc: '2.0', id: msg.id, result: await callTool(msg.params.name, msg.params.arguments ?? {}) });
        return json(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } });
      } catch (e) {
        return json(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: String(e.message) } });
      }
    });
  });
  // No socket timeout: a tool call may take many minutes.
  server.requestTimeout = 0;
  server.timeout = 0;
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/mcp`,
    token,
    calls,
    close: () => new Promise((done) => { server.close(done); server.closeAllConnections?.(); }),
  };
}

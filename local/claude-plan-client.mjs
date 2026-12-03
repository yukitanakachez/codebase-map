// Local runs only: a stand-in for the Anthropic client that sends the model calls through `claude -p`, so they
// run on the Claude plan login instead of an API key. It covers `messages.parse` and `beta.messages.parse`,
// with or without a JSON-schema output format; a call made any other way needs adding here. Load it only when
// AGENT_CLAUDE_PLAN=1, which local runs set. Not uploaded to Starwish (/local/ is in .starwishignore).
import { spawn } from 'node:child_process';

const TIMEOUT_MS = 5 * 60_000;
const DEFAULT_SYSTEM = 'You are a careful assistant. Answer only with the requested JSON.';

// The only variables `claude -p` gets. PATH, HOME, USER and TMPDIR are enough for a stored plan login;
// CLAUDE_CODE_OAUTH_TOKEN carries the login on a machine that signs in with a token. Auto-memory off keeps the
// machine owner's notes out of the model's context. No ANTHROPIC_*, STARWISH_*, other key or CLAUDE_CODE_USE_*
// ever reaches it. Proxy and CA variables (HTTPS_PROXY, NODE_EXTRA_CA_CERTS…) and CLAUDE_CONFIG_DIR are dropped
// on purpose: a local run goes to Anthropic directly, with the login in the default config dir.
// Never add --bare to the arguments: it ignores the plan login.
const PASS_THROUGH = ['PATH', 'HOME', 'USER', 'TMPDIR', 'CLAUDE_CODE_OAUTH_TOKEN'];

export function childEnv(source) {
  const env = {};
  for (const k of PASS_THROUGH) if (source[k] !== undefined) env[k] = source[k];
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  return env;
}

/** Runs `claude` with args, writes stdin, resolves { code, stdout, stderr }. The API key is never passed on. */
export function runClaude(bin, args, stdin, { timeoutMs = TIMEOUT_MS, spawnFn = spawn, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnFn(bin, args, { env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`claude -p timed out after ${timeoutMs} ms`)); }, timeoutMs);
    // One stream of UTF-8 each: a character can be split between two chunks.
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    // A claude that exits before reading all of stdin (a bad flag, an expired login) gives EPIPE here. Ignore
    // it: 'close' then reports the exit code and stderr, and the caller sees "gave no result (exit N)".
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

const asBlocks = (content) => (typeof content === 'string' ? [{ type: 'text', text: content }] : content);
const textOf = (content) => asBlocks(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');

/**
 * `claude -p` takes user turns only, so a conversation with earlier turns (a retry that quotes what was wrong) is
 * folded into a single user message that quotes them. A single user turn is passed as is, images included.
 */
export function foldMessages(messages) {
  if (messages.length === 1 && messages[0].role === 'user') return asBlocks(messages[0].content);
  const last = messages.at(-1);
  if (last.role !== 'user') throw new Error('the last message must be from the user');
  const earlier = messages.slice(0, -1).map((m) => `<${m.role}>\n${textOf(m.content)}\n</${m.role}>`).join('\n\n');
  return [{ type: 'text', text: `The conversation so far:\n\n${earlier}\n\nNow the user says:\n\n${textOf(last.content)}` }];
}

const systemText = (system) => {
  if (!system) return DEFAULT_SYSTEM;
  return typeof system === 'string' ? system : system.map((b) => b.text).join('\n');
};

// params.max_tokens is not passed on: `claude -p` has no flag for it.
export function buildArgs(params) {
  const args = [
    '-p',
    '--setting-sources', '',
    '--strict-mcp-config',
    '--tools', '',
    '--no-session-persistence',
    '--model', params.model,
    '--system-prompt', systemText(params.system),
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
  ];
  const effort = params.output_config?.effort;
  if (effort) args.push('--effort', effort);
  const schema = params.output_config?.format?.schema;
  if (schema) args.push('--json-schema', JSON.stringify(schema));
  return args;
}

// The error the SDK throws for output it cannot parse, so the agent's retry sees the same one in both places.
async function unparsed(why) {
  const message = `Failed to parse structured output: ${why}`;
  try {
    const { AnthropicError } = await import('@anthropic-ai/sdk');
    return new AnthropicError(message);
  } catch {
    return new Error(message); // the agent does not use the SDK
  }
}

/**
 * createClaudePlanClient({ bin, run, log }) -> an object with the two `parse` methods.
 * The reply has these fields of the SDK's: stop_reason, parsed_output, content and usage.
 */
export function createClaudePlanClient({ bin = 'claude', run = runClaude, log = (l) => console.error(l) } = {}) {
  async function parse(params) {
    const line = JSON.stringify({ type: 'user', message: { role: 'user', content: foldMessages(params.messages) } });
    const r = await run(bin, buildArgs(params), `${line}\n`);
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const result = lines.find((m) => m.type === 'result');
    if (!result) throw new Error(`claude -p gave no result (exit ${r.code}): ${r.stderr.slice(0, 300)}`);

    const models = Object.values(result.modelUsage ?? {});
    const sum = (k) => models.reduce((n, u) => n + (u[k] ?? 0), 0);
    const usage = { in: sum('inputTokens'), cacheWrite: sum('cacheCreationInputTokens'), cacheRead: sum('cacheReadInputTokens'), out: sum('outputTokens') };
    log(`[claude plan] ${params.model}: ${usage.in} in + ${usage.cacheWrite} cache-write + ${usage.cacheRead} cache-read, ${usage.out} out, ${result.duration_ms} ms`);
    const apiUsage = { input_tokens: usage.in, output_tokens: usage.out };

    // A refusal comes first, before any error or parse step: the SDK returns stop_reason "refusal" with
    // parsed_output null. The CLI copies the API's stop_reason onto the result line, and when no fallback model
    // retried it also sends a system line with subtype "model_refusal_no_fallback".
    const refused = result.stop_reason === 'refusal' || lines.some((m) => m.type === 'system' && m.subtype === 'model_refusal_no_fallback');
    if (refused) {
      const text = typeof result.result === 'string' ? result.result : '';
      return { stop_reason: 'refusal', content: text ? [{ type: 'text', text }] : [], parsed_output: null, usage: apiUsage };
    }

    if (result.is_error) {
      const why = [...(result.errors ?? []), ...(result.result !== undefined ? [String(result.result)] : [])].join('; ').slice(0, 300);
      // The CLI gave up on structured output: the same case as the SDK's parse error.
      if (result.subtype === 'error_max_structured_output_retries') throw await unparsed(why);
      throw new Error(`claude -p failed (${result.subtype ?? 'error'}): ${why}`);
    }

    const format = params.output_config?.format;
    const text = result.structured_output !== undefined ? JSON.stringify(result.structured_output) : String(result.result ?? '');
    // The SDK's own parse step: the format's `parse` when it has one, else the text read as JSON.
    let parsed_output = null;
    if (format?.type === 'json_schema') {
      try {
        parsed_output = 'parse' in format ? format.parse(text) : JSON.parse(text);
      } catch (e) {
        throw await unparsed(e);
      }
    }
    return { stop_reason: 'end_turn', content: [{ type: 'text', text }], parsed_output, usage: apiUsage };
  }
  return { messages: { parse }, beta: { messages: { parse } } };
}

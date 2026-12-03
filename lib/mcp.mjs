// A plain-fetch MCP client for the Starwish tool server (streamable HTTP, one JSON-RPC message per POST).
// It has run on Starwish as it is. Node's fetch stops waiting for an answer after 300 s: a tool call that can
// take longer needs another `fetch` (node:http with no response timeout) passed in.

const textOf = (result) => (result?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

export function createMcpClient({ url, token, fetch = globalThis.fetch }) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  let n = 0;

  async function rpc(method, params = {}) {
    const msg = { jsonrpc: '2.0', method, params };
    const notification = method.startsWith('notifications/');
    if (!notification) msg.id = ++n;
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(msg) });
    const session = res.headers.get('mcp-session-id');
    if (session) headers['mcp-session-id'] = session;
    const body = await res.text();
    if (notification) {
      if (!res.ok) throw new Error(`${method} answered ${res.status}`);
      return null;
    }
    if (!res.ok) throw new Error(`${method} answered ${res.status}: ${body.slice(0, 300)}`);
    let reply;
    try {
      reply = JSON.parse(body);
    } catch {
      // An SSE-framed answer: the last data: line.
      const data = body.split('\n').filter((l) => l.startsWith('data:')).pop();
      if (!data) throw new Error(`${method}: unreadable answer`);
      reply = JSON.parse(data.slice(5));
    }
    if (reply.error) throw new Error(`${method}: ${reply.error.message ?? JSON.stringify(reply.error)}`);
    return reply.result;
  }

  return {
    async init() {
      await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codebase-map', version: '0.1.0' } });
      await rpc('notifications/initialized');
    },
    async listTools() {
      return (await rpc('tools/list')).tools ?? [];
    },
    async call(name, args) {
      const result = await rpc('tools/call', { name, arguments: args });
      return { text: textOf(result), isError: Boolean(result?.isError) };
    },
  };
}

// Starwish's read_file returns at most 2,000 lines a call (more is refused: "max_lines … is over
// READ_FILE_MAX_LINES (2000)"), so a file is read in pages. Returns the text without a final newline.
export const READ_MAX_LINES = 2000;
export async function readText(mcp, path) {
  const lines = [];
  let start = 1;
  for (let page = 0; page < 10000; page++) {
    const r = await mcp.call('read_file', { path, start_line: start, max_lines: READ_MAX_LINES });
    if (r.isError) throw new Error(`could not read ${path}`);
    const f = JSON.parse(r.text);
    if (f.binary) throw new Error(`${path} is not a text file`);
    const got = f.text === '' ? [] : f.text.replace(/\n$/, '').split('\n');
    lines.push(...got);
    start += got.length;
    if (got.length === 0 || !(start <= (f.total_lines ?? 0))) return lines.join('\n');
  }
  throw new Error(`${path} is too long to read`);
}

// Writes a long text whole: write_file takes the first part, then `cat >>` appends each further part given as
// stdin (the path goes through the environment, never into the command). A surrogate pair is never split.
export const WRITE_PART_CHARS = 100000;
export async function writeBig(mcp, path, content) {
  const parts = [];
  let at = 0;
  while (at < content.length || parts.length === 0) {
    let end = Math.min(at + WRITE_PART_CHARS, content.length);
    const last = content.charCodeAt(end - 1);
    if (end < content.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(content.slice(at, end));
    at = end;
  }
  const first = await mcp.call('write_file', { path, content: parts[0] });
  if (first.isError) throw new Error(`could not write ${path}`);
  for (const part of parts.slice(1)) {
    const r = await mcp.call('run_command', { command: 'cat >> "$TARGET"', env: { TARGET: path }, stdin: part });
    if (r.isError || JSON.parse(r.text).exit_code !== 0) throw new Error(`could not append to ${path}`);
  }
}

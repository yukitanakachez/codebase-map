// A hand-written stand-in for api.github.com, answering from test/fixtures/github.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DIR = fileURLToPath(new URL('../fixtures/github/', import.meta.url));
const readJson = (name) => JSON.parse(readFileSync(DIR + name, 'utf8'));

function answer(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] !== 'repos' || parts.length < 3) return { status: 404, body: { message: 'Not Found' } };
  const [, owner, repo, kind, ...rest] = parts;
  if (`${owner}/${repo}`.toLowerCase() !== 'acme/tiny-shop') return { status: 404, body: { message: 'Not Found' } };
  if (!kind) return { status: 200, body: readJson('repo.json') };
  if (kind === 'commits' && rest.length === 1) {
    return rest[0] === 'main' ? { status: 200, body: readJson('commit.json') } : { status: 404, body: { message: 'Not Found' } };
  }
  if (kind === 'git' && rest[0] === 'trees' && rest.length === 2) {
    return { status: 200, body: readJson('tree.json') };
  }
  if (kind === 'contents' && rest.length) {
    try {
      return { status: 200, body: readFileSync(DIR + 'files/' + rest.join('/')) };
    } catch {
      return { status: 404, body: { message: 'Not Found' } };
    }
  }
  return { status: 404, body: { message: 'Not Found' } };
}

export function createFakeGithub({ respond } = {}) {
  const calls = [];
  async function fetch(url, init = {}) {
    calls.push({ url: String(url), headers: { ...(init.headers || {}) } });
    const n = calls.length;
    const over = respond ? respond(String(url), n) : undefined;
    const { status, body } = over || answer(String(url));
    const isObject = body && typeof body === 'object' && !(body instanceof Uint8Array);
    return new Response(isObject ? JSON.stringify(body) : body, { status });
  }
  return { fetch, calls };
}

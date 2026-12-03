// Reads a public repo through api.github.com: GET only, at most `limit` requests a job.
import { MAX_GITHUB_REQUESTS, MAX_MANIFESTS, MAX_FILES_READ, FILE_CHARS, SOURCES_CHARS, MIN_CODE_FILES } from './limits.mjs';
import { isCodeFile, isManifest, isReadme, depthOf } from './filetypes.mjs';

const HOST = 'https://api.github.com';

export class GithubError extends Error {
  constructor(kind, status, message) {
    super(message);
    this.name = 'GithubError';
    this.kind = kind;
    this.status = status;
  }
}

function kindOf(status) {
  if (status === 404) return 'not-found';
  if (status === 403 || status === 429 || status >= 500) return 'busy';
  return 'failed';
}

export function createGithub({ fetch = globalThis.fetch, token = process.env.GITHUB_TOKEN, limit = MAX_GITHUB_REQUESTS } = {}) {
  let sent = 0;
  async function get(path, accept) {
    if (sent >= limit) throw new GithubError('cap', 0, `GitHub request limit of ${limit} reached`);
    sent += 1;
    const headers = {
      'User-Agent': 'codebase-map',
      'X-GitHub-Api-Version': '2022-11-28',
      Accept: accept || 'application/vnd.github+json',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    let res;
    try {
      res = await fetch(HOST + path, { method: 'GET', headers });
    } catch {
      throw new GithubError('busy', 0, 'GitHub did not answer');
    }
    if (!res.ok) throw new GithubError(kindOf(res.status), res.status, `GitHub answered ${res.status}`);
    return res;
  }
  return {
    get requests() {
      return sent;
    },
    async json(path) {
      const res = await get(path);
      try {
        return await res.json();
      } catch {
        throw new GithubError('failed', res.status, 'GitHub answer was not JSON');
      }
    },
    async raw(path) {
      const res = await get(path, 'application/vnd.github.raw');
      let bytes;
      try {
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch {
        throw new GithubError('busy', res.status, 'GitHub answer was cut off');
      }
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return null;
      }
    },
  };
}

const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
const contentsPath = (fullName, sha, path) => `/repos/${fullName}/contents/${encodePath(path)}?ref=${sha}`;
const byDepthThenPath = (a, b) => depthOf(a) - depthOf(b) || (a < b ? -1 : a > b ? 1 : 0);

export async function checkRepo(gh, { owner, repo }) {
  let info;
  try {
    info = await gh.json(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
  } catch (e) {
    if (e instanceof GithubError && e.kind === 'not-found') return { ok: false, reason: 'not-found' };
    throw e;
  }
  if (info.private === true) return { ok: false, reason: 'not-found' };
  if (info.size === 0) return { ok: false, reason: 'empty' };
  const fullName = info.full_name;
  const defaultBranch = info.default_branch;

  let c;
  try {
    c = await gh.json(`/repos/${fullName}/commits/${encodeURIComponent(defaultBranch)}`);
  } catch (e) {
    if (e instanceof GithubError && (e.status === 409 || e.status === 404)) return { ok: false, reason: 'empty' };
    throw e;
  }
  const commit = { sha: c.sha, date: c.commit?.committer?.date };

  const t = await gh.json(`/repos/${fullName}/git/trees/${commit.sha}?recursive=1`);
  if (t.truncated === true) return { ok: false, reason: 'truncated' };
  const tree = [];
  for (const e of t.tree || []) {
    if (e.type === 'blob') tree.push({ path: e.path, type: 'file', size: e.size ?? 0 });
    else if (e.type === 'tree') tree.push({ path: e.path, type: 'dir', size: 0 });
  }
  const files = tree.filter((e) => e.type === 'file').map((e) => e.path);
  if (files.filter(isCodeFile).length < MIN_CODE_FILES) return { ok: false, reason: 'too-little-code' };

  const readme = files.filter((p) => isReadme(p)).sort(byDepthThenPath)[0];
  const manifests = files.filter((p) => isManifest(p)).sort(byDepthThenPath).slice(0, MAX_MANIFESTS);
  const front = {};
  for (const path of [...(readme ? [readme] : []), ...manifests]) {
    try {
      const text = await gh.raw(contentsPath(fullName, commit.sha, path));
      if (text !== null) front[path] = text;
    } catch {
      // a front file that fails is left out; it is no refusal
    }
  }

  return {
    ok: true,
    repo: { fullName, description: info.description, language: info.language, topics: info.topics || [], defaultBranch },
    commit,
    tree,
    front,
  };
}

export async function readSources(gh, { fullName, sha, paths, front = {} }) {
  const files = [];
  let used = 0;
  let stopped = null;
  for (const path of paths.slice(0, MAX_FILES_READ)) {
    if (used >= SOURCES_CHARS) break;
    let text;
    if (Object.hasOwn(front, path)) {
      text = front[path];
    } else {
      try {
        text = await gh.raw(contentsPath(fullName, sha, path));
      } catch (e) {
        stopped = e instanceof GithubError && (e.kind === 'cap' || e.kind === 'busy') ? e.kind : 'failed';
        break;
      }
      if (text === null) continue;
    }
    let cut = text.length > FILE_CHARS;
    let body = cut ? text.slice(0, FILE_CHARS) : text;
    if (used + body.length > SOURCES_CHARS) {
      body = body.slice(0, SOURCES_CHARS - used);
      cut = true;
    }
    used += body.length;
    files.push({ path, text: body, cut });
  }
  return { files, stopped };
}

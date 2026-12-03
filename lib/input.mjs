// Step 1.1: find the one GitHub repo the buyer means, in params.repo, the request text or the input files.
// No package imports and no network.
import { INPUT_FILE_BYTES, INPUT_MAX_FILES } from './limits.mjs';

// github.com pages that are not a user or organisation.
const RESERVED = new Set(['features', 'about', 'pricing', 'topics', 'orgs', 'settings', 'marketplace', 'sponsors', 'explore', 'login', 'join', 'collections', 'enterprise', 'search', 'notifications', 'issues', 'pulls', 'security', 'apps', 'site', 'customer-stories', 'readme', 'trending', 'new', 'codespaces', 'contact', 'solutions', 'resources', 'account', 'users', 'organizations', 'sessions', 'signup']);

const REPO_LINK = /(?<![A-Za-z0-9._@-])(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)/gi;
const OTHER_HOST = /(?<![A-Za-z0-9-])(?:[a-z0-9-]+\.)*(?:gitlab\.com|bitbucket\.org|codeberg\.org|sourceforge\.net)(?![A-Za-z0-9-]|\.[A-Za-z])/i;
const ARCHIVE = /(?<![\w.-])(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\S*?\.(?:zip|tar\.gz|tgz)(?![\w-])/i;

function cleanRepo(name) {
  let r = name.replace(/\.+$/, '');
  if (/\.git$/i.test(r)) r = r.slice(0, -4);
  r = r.replace(/\.+$/, '');
  return r && r !== '.' && r !== '..' ? r : null;
}

function addRepo(list, owner, repo) {
  const key = `${owner}/${repo}`.toLowerCase();
  if (!list.some((x) => `${x.owner}/${x.repo}`.toLowerCase() === key)) list.push({ owner, repo });
}

export function parseRepoLinks(text) {
  const repos = [];
  const s = typeof text === 'string' ? text : '';
  for (const m of s.matchAll(REPO_LINK)) {
    const repo = cleanRepo(m[2]);
    if (!repo || RESERVED.has(m[1].toLowerCase())) continue;
    addRepo(repos, m[1], repo);
  }
  return { repos, otherHost: OTHER_HOST.test(s) || ARCHIVE.test(s) };
}

export function parseRepoParam(value) {
  if (typeof value !== 'string') return { repos: [], otherHost: false };
  const v = value.trim();
  const plain = /^([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)\/([A-Za-z0-9._-]+)$/.exec(v);
  if (plain) {
    const repo = cleanRepo(plain[2]);
    if (repo && !RESERVED.has(plain[1].toLowerCase())) return { repos: [{ owner: plain[1], repo }], otherHost: false };
  }
  return parseRepoLinks(v);
}

const decide = (found, source) => {
  if (found.repos.length > 1) return { ok: false, reason: 'many-repos' };
  if (found.repos.length === 1) return { ok: true, ...found.repos[0], source };
  return null;
};

async function run(mcp, command, env) {
  const r = await mcp.call('run_command', { command, env });
  if (r.isError) return null;
  try {
    const out = JSON.parse(r.text);
    return out.exit_code === 0 ? out : null;
  } catch {
    return null;
  }
}

async function readInputFiles(mcp, paths) {
  const dir = `${paths.job}/input`;
  const listed = await run(mcp, `find "$DIR" -type f | sort | head -n ${INPUT_MAX_FILES}`, { DIR: dir });
  const files = (listed?.stdout ?? '').split('\n').filter(Boolean).slice(0, INPUT_MAX_FILES);
  const found = { repos: [], otherHost: false };
  for (const file of files) {
    const got = await run(mcp, `head -c ${INPUT_FILE_BYTES} -- "$FILE"`, { FILE: file });
    if (!got || typeof got.stdout !== 'string' || got.stdout.includes('\0')) continue;
    const one = parseRepoLinks(got.stdout);
    for (const r of one.repos) addRepo(found.repos, r.owner, r.repo);
    found.otherHost ||= one.otherHost;
  }
  return found;
}

export async function findRepo({ request, mcp, paths } = {}) {
  try {
    const params = request?.params;
    const repoParam = params && typeof params === 'object' ? params.repo : undefined;
    let otherHost = false;
    if (typeof repoParam === 'string' && repoParam.trim() !== '') {
      const found = parseRepoParam(repoParam);
      return decide(found, 'params') ?? { ok: false, reason: found.otherHost ? 'other-host' : 'no-link' };
    }
    const fromText = parseRepoLinks(typeof request?.request === 'string' ? request.request : '');
    const decided = decide(fromText, 'request');
    if (decided) return decided;
    otherHost = fromText.otherHost;
    const fromFiles = await readInputFiles(mcp, paths);
    const filesDecided = decide(fromFiles, 'files');
    if (filesDecided) return filesDecided;
    otherHost ||= fromFiles.otherHost;
    return { ok: false, reason: otherHost ? 'other-host' : 'no-link' };
  } catch {
    return { ok: false, reason: 'no-link' };
  }
}

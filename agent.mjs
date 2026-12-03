// Codebase Map's harness program: runs one job through Starwish's tool server. One public GitHub repo link in; a
// checked map of its code out (map.html, poster.svg and .png, architecture.mmd, README-snippet.md, map.json).
// The order is the starter's: check the input, post progress, do the work, print the evidence, write result.md,
// leave a plain note on a crash. Progress lines are fixed phrases: they never carry the buyer's words or a result.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceBlock } from './lib/evidence.mjs';
import { createMcpClient, writeBig } from './lib/mcp.mjs';
import { jobPaths } from './lib/paths.mjs';
import { findRepo } from './lib/input.mjs';
import { createGithub, checkRepo, readSources, GithubError } from './lib/github.mjs';
import { pickFiles } from './lib/pick.mjs';
import { makeCheckedMap } from './lib/mapmodel.mjs';
import { layoutMap } from './lib/layout.mjs';
import { posterSvg } from './lib/svg.mjs';
import { mapPage } from './lib/page.mjs';
import { mermaidDiagram, readmeSnippet } from './lib/mermaid.mjs';
import { MAX_MODEL_CALLS, MIN_FILES_READ } from './lib/limits.mjs';
import { refusalNote, NO_MAP_NOTE, GITHUB_BUSY_NOTE, CRASH_NOTE, buildEvidence, resultMarkdown } from './lib/result.mjs';

const CHECK_TIMEOUT_SECONDS = 240;
const EMPTY_REPORT = {
  files: [], png: {}, svg: {}, page: { parsed: false, parts: [], links: [], outside: [], panelOpens: null },
  mermaid: { by: 'grammar', ok: false, nodes: 0 }, mapJson: { parsed: false, parts: 0 },
};

/** Wraps the model client: counts `messages.parse` calls and throws at one more than `max`. */
export function countedClaude(client, max = MAX_MODEL_CALLS) {
  let count = 0;
  return {
    get count() { return count; },
    messages: {
      async parse(...args) {
        if (count >= max) throw new Error(`more than ${max} model calls in one job`);
        count += 1;
        return client.messages.parse(...args);
      },
    },
  };
}

export async function runJob({ request, mcp, paths, anthropic, githubFetch = globalThis.fetch, githubToken = process.env.GITHUB_TOKEN, log = () => {} }) {
  const resultPath = join(paths.output, 'result.md');
  // Progress is for the buyer's screen only: a refused line (Starwish limits how many a minute) must not end the job.
  const say = async (message) => {
    try {
      const r = await mcp.call('progress', { message });
      if (r?.isError) log(`progress "${message}" was refused`);
    } catch (e) { log(`progress "${message}" was not posted: ${String(e?.message ?? e).slice(0, 200)}`); }
  };
  // A refused write is an error: runToEnd's apology and exit 1 then apply, and the log says why.
  const write = async (path, content) => {
    const r = await mcp.call('write_file', { path, content });
    if (r.isError) throw new Error(`could not write ${path}: ${String(r.text).slice(0, 200)}`);
  };
  const saveWork = (name, value) => writeBig(mcp, join(paths.work, name), JSON.stringify(value, null, 2));
  const refuse = async (reason) => {
    await write(resultPath, refusalNote(reason));
    log(`stopped: ${reason}`);
    return { ok: false, reason };
  };
  const fail = async (reason) => {
    await write(resultPath, NO_MAP_NOTE);
    log(`stopped: no reliable map (${reason})`);
    return { ok: false, failed: true, reason };
  };

  // 1. Check the input, and refuse before anything is paid for.
  const found = await findRepo({ request, mcp, paths });
  if (!found.ok) return refuse(found.reason);
  await say('Checking the repo');
  const gh = createGithub({ fetch: githubFetch, token: githubToken });
  const checked = await checkRepo(gh, { owner: found.owner, repo: found.repo });
  if (!checked.ok) return refuse(checked.reason);
  const { repo, commit, tree, front } = checked;
  await saveWork('front.json', front);

  // 2. Pick and read the files (call A is the first paid call).
  await say('Reading the code');
  const claude = countedClaude(anthropic, MAX_MODEL_CALLS);
  const picked = await pickFiles({ anthropic: claude, repo, tree, front });
  await saveWork('pick.json', { paths: picked.paths, usedFallback: picked.usedFallback, why: picked.why, reply: picked.reply });
  const read = await readSources(gh, { fullName: repo.fullName, sha: commit.sha, paths: picked.paths, front });
  const sources = read.files;
  await saveWork('sources.json', { stopped: read.stopped, files: sources });
  if (sources.length < MIN_FILES_READ) return fail(`only ${sources.length} files could be read`);

  // 3. Call B and the checks against the repo.
  const made = await makeCheckedMap({
    anthropic: claude, repo, commit, tree, sources,
    save: (n, reply) => saveWork(`map-model-${n}.json`, reply),
    log,
  });
  if (!made.ok) return fail(made.why);
  const { map } = made;

  // 4. Draw and write the files.
  await say('Drawing the map');
  const layout = layoutMap(map);
  const outputs = {
    'poster.svg': posterSvg(map, layout),
    'map.html': mapPage(map, layout),
    'architecture.mmd': mermaidDiagram(map),
    'README-snippet.md': readmeSnippet(map),
    'map.json': JSON.stringify(map, null, 2),
  };
  for (const [name, content] of Object.entries(outputs)) await writeBig(mcp, join(paths.output, name), content);

  // 5. Make the PNG and read everything back.
  await say('Checking the files');
  const script = join(paths.agent, 'scripts', 'check-outputs.mjs');
  let report = EMPTY_REPORT;
  try {
    const r = await mcp.call('run_command', {
      command: `node "${script}" --output "${paths.output}" --work "${paths.work}"`,
      timeout_seconds: CHECK_TIMEOUT_SECONDS,
    });
    const ran = JSON.parse(r.text);
    if (r.isError || ran.exit_code !== 0) throw new Error(`the check script exited with ${ran.exit_code}`);
    report = JSON.parse(String(ran.stdout).trim().split('\n').pop());
  } catch (e) {
    log(`the check script gave no report: ${String(e?.message ?? e).slice(0, 200)}`);
  }

  // 6. The evidence, read back from the written files, for the job log and result.md.
  const evidenceText = evidenceBlock(buildEvidence({
    map, tree, sources, report, modelCalls: claude.count, githubRequests: gh.requests, linksProposed: made.linksProposed,
  }));
  log(evidenceText);
  await write(resultPath, resultMarkdown({ map, tree, evidenceText }));
  await say('Done');
  return { ok: true };
}

/** Runs the job; returns the exit code: 0 for done and for a refusal, 1 for no map and for a crash. */
export async function runToEnd(args) {
  const { mcp, paths } = args;
  const log = args.log ?? (() => {});
  try {
    const out = await runJob(args);
    return out.failed ? 1 : 0;
  } catch (e) {
    log(String(e?.stack ?? e));
    const note = e instanceof GithubError && e.kind === 'busy' ? GITHUB_BUSY_NOTE : CRASH_NOTE;
    // Leave a plain note so the buyer is not left with nothing; the job still ends as failed.
    await mcp.call('write_file', { path: join(paths.output, 'result.md'), content: note }).catch(() => {});
    return 1;
  }
}

async function main() {
  const paths = jobPaths(process.env);
  const requestFile = process.env.STARWISH_REQUEST_FILE || join(paths.job, 'request.json');
  const mcp = createMcpClient({ url: process.env.STARWISH_MCP_URL, token: process.env.STARWISH_MCP_TOKEN });
  try {
    const request = JSON.parse(readFileSync(requestFile, 'utf8'));
    await mcp.init();
    // Local runs set AGENT_CLAUDE_PLAN=1 to use the Claude plan through `claude -p` (local/ is not uploaded);
    // Starwish uses the SDK and its key.
    const anthropic = process.env.AGENT_CLAUDE_PLAN === '1'
      ? (await import('./local/claude-plan-client.mjs')).createClaudePlanClient()
      : new (await import('@anthropic-ai/sdk')).default();
    const code = await runToEnd({ request, mcp, paths, anthropic, log: (l) => console.log(l) });
    console.log(code === 0 ? 'done' : 'done: nothing made');
    process.exitCode = code;
  } catch (e) {
    console.error(e?.stack ?? e);
    await mcp.call('write_file', { path: join(paths.output, 'result.md'), content: CRASH_NOTE }).catch(() => {});
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

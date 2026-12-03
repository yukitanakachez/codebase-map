// The words of result.md and the evidence of a job. Pure: it formats what other steps read from GitHub, counted
// by code or read back from the written files. Text from the repo or the model is made safe before it is shown.
import { commitLink } from './links.mjs';

const EXAMPLE = 'https://github.com/expressjs/express';
const SEND = `Send one link to a public GitHub repo, for example ${EXAMPLE}.`;

const REFUSALS = {
  'no-link': ['No GitHub repo link found', 'The request, its repo field and the attached text files hold no link to a GitHub repo.', SEND],
  'other-host': ['Only GitHub repos are read', 'The link points to another host. Only public GitHub repos are read, so no map was made.', SEND],
  'many-repos': ['One repo a job, please', 'The request holds links to two or more different repos.', `Send them one at a time, each as one link such as ${EXAMPLE}.`],
  'not-found': ['The repo was not found', 'GitHub says this repo does not exist or is not public.', `Check the spelling, or make the repo public, and send it again as a link such as ${EXAMPLE}.`],
  'empty': ['Nothing to map yet', 'The repo is empty: it holds no files.', `Send a repo that already has code in it, such as ${EXAMPLE}.`],
  'truncated': ['The repo is too large to map whole', 'GitHub could not list all of the repo\'s files, so its paths could not be checked.', `Send a smaller repo, for example ${EXAMPLE}.`],
  'too-little-code': ['Not enough code to map', 'The repo holds fewer than 3 code files.', `Send a repo with more code in it, for example ${EXAMPLE}.`],
};

export function refusalNote(reason) {
  const [head, wrong, send] = REFUSALS[reason] ?? REFUSALS['no-link'];
  return `# ${head}\n\n${wrong}\n\n${send}\n`;
}

export const NO_MAP_NOTE = '# No map could be made\n\nNo reliable map could be made of this repo: the answers we got did not match the files that are really in it.\nNothing is shown that could not be checked. Please try again, or try another repo.\n';
export const GITHUB_BUSY_NOTE = '# GitHub is not answering\n\nGitHub is not answering right now, so the repo could not be read. Nothing was made. Please try again later.\n';
export const CRASH_NOTE = '# The job could not be finished\n\nSomething went wrong on our side. Please try again.\n';

const fold = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
// Inline markdown made safe: one line, no markup, no table break.
const safe = (v) => fold(v).replace(/[\\|`*_[\]<>&~#!]/g, '\\$&');
const pathText = (p) => (typeof p === 'string' ? p : p?.path);

// How the parts' file counts tie to the repo's list: files in no part, and files counted in more than one part.
function coverage(map, tree) {
  const files = tree.filter((e) => e.type === 'file').map((e) => e.path);
  const inPart = (f, p) => p.paths.some((x) => (x.type === 'file' ? f === x.path : f.startsWith(`${x.path}/`)));
  let outside = 0;
  let counted = 0;
  for (const f of files) {
    const n = map.parts.filter((p) => inPart(f, p)).length;
    if (n === 0) outside += 1;
    counted += n;
  }
  return { total: files.length, outside, overlap: counted - (files.length - outside) };
}

export function buildEvidence({ map, tree, sources, report, modelCalls, githubRequests, linksProposed }) {
  const treeFiles = new Set(tree.filter((e) => e.type === 'file').map((e) => e.path));
  const treeAll = new Set(tree.map((e) => e.path));
  const page = report?.page ?? {};
  const parsed = page.parsed === true;

  const shown = parsed ? (page.parts ?? []).flatMap((p) => p.paths ?? []).map(pathText) : [];
  const pathsOk = shown.filter((p) => typeof p === 'string' && treeAll.has(p)).length;

  const texts = new Map(sources.map((s) => [s.path, fold(s.text)]));
  const links = parsed ? page.links ?? [] : [];
  const quotesOk = links.filter((l) => {
    const text = texts.get(l.evidencePath);
    const quote = fold(l.evidenceQuote);
    return text !== undefined && quote !== '' && text.includes(quote);
  }).length;

  const pageParts = parsed ? (page.parts ?? []).length : null;
  const png = report?.png ?? {};
  const svgBoxes = report?.svg?.partBoxes ?? 0;
  const mer = report?.mermaid ?? {};
  const kept = map.counts?.linksKept ?? map.links.length;

  const cov = coverage(map, tree);
  const json = report?.mapJson?.partInfo ?? [];
  const htmlParts = parsed ? page.parts ?? [] : [];
  const sum = map.parts.reduce((n, p) => n + p.fileCount, 0);
  const countsOk = parsed && report?.mapJson?.parsed === true && json.length === map.parts.length && htmlParts.length === map.parts.length
    && map.parts.every((p, i) => json[i]?.fileCount === p.fileCount && htmlParts[i]?.fileCount === p.fileCount)
    && sum - cov.overlap + cov.outside === cov.total;
  const shownN = map.parts.reduce((n, p) => n + p.paths.length, 0);
  const shownOk = parsed && report?.mapJson?.parsed === true && json.length === map.parts.length && htmlParts.length === map.parts.length
    && map.parts.every((p, i) => json[i]?.paths === p.paths.length && (htmlParts[i]?.paths ?? []).length === p.paths.length);

  const facts = [
    { name: 'Repo', value: map.repo.fullName },
    { name: 'Default branch', value: map.repo.defaultBranch },
    { name: 'Commit', value: map.commit.sha },
    { name: 'Commit date', value: map.commit.date },
    { name: 'Files in the repo list', value: treeFiles.size },
    { name: 'Files read', value: sources.length },
    { name: 'Parts', value: map.parts.length },
    { name: 'Arrows kept of proposed', value: `${kept} of ${linksProposed}` },
    { name: 'Model calls', value: modelCalls },
    { name: 'GitHub requests', value: githubRequests },
  ];
  const files = (report?.files ?? []).map((f) => ({ path: f.name, bytes: f.bytes }));
  const checks = [
    { name: `every file path in map.html exists in the repo at this commit (${pathsOk} of ${shown.length})`, pass: parsed && shown.length > 0 && pathsOk === shown.length },
    { name: `every arrow's quoted line is in the file it names (${quotesOk} of ${links.length})`, pass: parsed && quotesOk === links.length },
    { name: `map.html holds ${pageParts ?? 'no readable'} parts, the same as map.json`, pass: parsed && report?.mapJson?.parsed === true && pageParts === report.mapJson.parts && pageParts === map.parts.length },
    { name: 'map.html loads nothing from another site', pass: parsed && Array.isArray(page.outside) && page.outside.length === 0 },
    { name: "map.html opens a part's panel in headless Chrome", pass: page.panelOpens === true },
    { name: `poster.png is a PNG, ${png.width ?? '?'} x ${png.height ?? '?'} pixels, at least 1200 wide`, pass: png.isPng === true && png.width >= 1200 },
    { name: `poster.svg holds ${svgBoxes} part boxes`, pass: svgBoxes > 0 && svgBoxes === map.parts.length },
    {
      name: `architecture.mmd ${mer.by === 'mermaid' ? 'parses as Mermaid' : "matches the emitter's line grammar"} and holds ${mer.nodes ?? 0} nodes`,
      pass: mer.ok === true && mer.nodes > 0,
    },
    { name: `files per part, read back from map.json and map.html, match the table and add up to the repo's ${cov.total} files (parts ${sum}, counted twice ${cov.overlap}, in no part ${cov.outside})`, pass: countsOk },
    { name: `paths shown per part in map.html and map.json match the table (${shownN} paths in ${map.parts.length} parts)`, pass: shownOk },
  ];
  return { facts, files, checks };
}

export function resultMarkdown({ map, tree = [], evidenceText }) {
  const rows = map.parts.map((p) => `| ${safe(p.name)} | ${safe(p.kind)} | ${Number(p.fileCount)} | ${p.paths.length} |`);
  const cov = coverage(map, tree);
  if (cov.outside > 0) rows.push(`| Not in any part | - | ${cov.outside} | - |`);
  const longest = Math.max(0, ...String(evidenceText).match(/`+/g)?.map((r) => r.length) ?? [0]);
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const read = map.filesRead.map((f) => `- ${safe(f)}`);
  return [
    `# Map of ${safe(map.repo.fullName)}`,
    '',
    `Repo: ${safe(map.repo.fullName)}, at commit [${map.commit.short}](${commitLink(map)}) (${safe(map.commit.date)}).`,
    '',
    safe(map.summary),
    '',
    '## Parts',
    '',
    '| Part | Kind | Files in part | Paths shown in the map |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    `Files in part is counted from the repo's file list at this commit (the repo lists ${cov.total} files${cov.overlap > 0 ? `; ${cov.overlap} are counted in more than one part` : ''}). Paths shown in the map is how many files or folders the part's panel in map.html names; a folder stands for all the files under it.`,
    '',
    '## How to use the files',
    '',
    '- `map.html`: open it with a double-click. Click a part to see its key paths, and the arrows with the lines they are quoted from.',
    '- `poster.png` and `poster.svg`: the same map as a still picture.',
    '- `README-snippet.md`: paste it into your README; `architecture.mmd` is the diagram alone.',
    '- `map.json`: the checked data the other files were drawn from.',
    '',
    '## Limits',
    '',
    `The map is drawn from the ${map.filesRead.length} files listed below as read, not from every file of the ${map.counts.treeFiles} in the repo. map.html lists only the paths shown per part in the table above, not every file of a part: a folder link covers the files under it, which the "Files in part" column counts.`,
    '',
    '## Files read',
    '',
    ...read,
    '',
    '## Evidence',
    '',
    fence,
    evidenceText,
    fence,
    '',
  ].join('\n');
}

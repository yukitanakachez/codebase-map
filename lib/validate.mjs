// Step 6 of DESIGN.md: check the model's map (call B) against the repo. Pure code, no imports but kinds and limits.
//
// validateMap({ model, tree, sources, repo, commit }) returns { ok, map, dropped }.
//   ok       true when at least MIN_PARTS parts are left.
//   dropped  [{ what, why }] in plain words, for the retry of call B.
//   map      the checked data (becomes map.json; every drawing step reads it):
//     {
//       version: 1,
//       repo:   { fullName, defaultBranch, description },
//       commit: { sha, short (first 7 characters), date },
//       summary,                                   // <= 300 chars, one line
//       parts: [{ id: 'p1'..'pN', name (<= 40), kind (one of lib/kinds.mjs), purpose (<= 280),
//                 paths: [{ path, type: 'file' | 'dir', read }],   // 1-12, exactly as in the tree
//                 fileCount }],                    // files of the tree in the part, each counted once
//       links: [{ from, to, label (<= 40), evidencePath, evidenceQuote (<= 160, as the model gave it) }],
//       filesRead: [path],                         // the paths of `sources`
//       counts: { treeFiles, filesRead, linksProposed, linksKept },
//     }
// At most 14 parts and 30 links. Every number comes from the tree and the lists, never from the model.
import { isKind } from './kinds.mjs';
import { MIN_PARTS } from './limits.mjs';

const MAX_PARTS = 14;
const MAX_LINKS = 30;
const MAX_PATHS = 12;
const MIN_QUOTE = 8;
const QUOTE_KEPT = 160;

const fold = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const cut = (v, n) => fold(v).slice(0, n).trim();

export function validateMap({ model, tree, sources, repo, commit }) {
  const dropped = [];
  const byPath = new Map(tree.map((e) => [e.path, e.type]));
  const treeFiles = tree.filter((e) => e.type === 'file').map((e) => e.path);
  const sourceText = new Map(sources.map((s) => [s.path, fold(s.text)]));
  const modelParts = Array.isArray(model?.parts) ? model.parts : [];
  const modelLinks = Array.isArray(model?.links) ? model.links : [];

  const parts = [];
  const idMap = new Map(); // model id -> new id; the first model part with an id owns it, kept or not
  const idsSeen = new Set();
  for (const mp of modelParts) {
    const firstOfId = !idsSeen.has(mp?.id);
    idsSeen.add(mp?.id);
    const label = `part "${fold(mp?.name) || fold(mp?.id)}"`;
    const name = cut(mp?.name, 40);
    if (!name) { dropped.push({ what: label, why: 'it has no name' }); continue; }
    if (parts.length >= MAX_PARTS) { dropped.push({ what: label, why: `more than ${MAX_PARTS} parts` }); continue; }
    const paths = [];
    for (const raw of Array.isArray(mp.paths) ? mp.paths : []) {
      const given = String(raw);
      let path = given;
      let type = byPath.get(path);
      if (!type && path.endsWith('/') && byPath.get(path.slice(0, -1)) === 'dir') { path = path.slice(0, -1); type = 'dir'; }
      if (!type) { dropped.push({ what: `path ${given} of ${label}`, why: 'not in the repo' }); continue; }
      if (paths.some((p) => p.path === path)) { dropped.push({ what: `path ${given} of ${label}`, why: 'listed twice' }); continue; }
      if (paths.length >= MAX_PATHS) { dropped.push({ what: `path ${given} of ${label}`, why: `more than ${MAX_PATHS} paths in the part` }); continue; }
      paths.push({ path, type, read: type === 'file' && sourceText.has(path) });
    }
    if (!paths.length) { dropped.push({ what: label, why: 'none of its paths are in the repo' }); continue; }
    const id = `p${parts.length + 1}`;
    if (firstOfId) idMap.set(mp.id, id);
    const files = new Set();
    for (const f of treeFiles) {
      if (paths.some((p) => (p.type === 'file' ? f === p.path : f.startsWith(p.path + '/')))) files.add(f);
    }
    parts.push({
      id, name, kind: isKind(mp.kind) ? mp.kind : 'core', purpose: cut(mp.purpose, 280), paths, fileCount: files.size,
    });
  }

  const links = [];
  const seen = new Set();
  for (const ml of modelLinks) {
    const what = `link ${fold(ml?.from)} -> ${fold(ml?.to)}`;
    const from = idMap.get(ml?.from);
    const to = idMap.get(ml?.to);
    if (!from || !to) { dropped.push({ what, why: 'an end is not a kept part' }); continue; }
    if (from === to) { dropped.push({ what, why: 'it links a part to itself' }); continue; }
    const text = sourceText.get(ml.evidence_path);
    if (text === undefined) { dropped.push({ what, why: `evidence_path ${ml.evidence_path} is not one of the files read` }); continue; }
    const quote = fold(ml.evidence_quote);
    if (quote.length < MIN_QUOTE) { dropped.push({ what, why: `the quote is shorter than ${MIN_QUOTE} characters` }); continue; }
    if (!text.includes(quote)) { dropped.push({ what, why: `the quote is not found in ${ml.evidence_path}` }); continue; }
    if (seen.has(from + '>' + to)) { dropped.push({ what, why: 'same ends as an earlier link' }); continue; }
    if (links.length >= MAX_LINKS) { dropped.push({ what, why: `more than ${MAX_LINKS} links` }); continue; }
    seen.add(from + '>' + to);
    links.push({
      from, to, label: cut(ml.label, 40), evidencePath: ml.evidence_path,
      evidenceQuote: String(ml.evidence_quote).slice(0, QUOTE_KEPT),
    });
  }

  const filesRead = sources.map((s) => s.path);
  const map = {
    version: 1,
    repo: { fullName: repo.fullName, defaultBranch: repo.defaultBranch, description: repo.description },
    commit: { sha: commit.sha, short: String(commit.sha).slice(0, 7), date: commit.date },
    summary: cut(model?.summary, 300),
    parts,
    links,
    filesRead,
    counts: { treeFiles: treeFiles.length, filesRead: filesRead.length, linksProposed: modelLinks.length, linksKept: links.length },
  };
  return { ok: parts.length >= MIN_PARTS, map, dropped };
}

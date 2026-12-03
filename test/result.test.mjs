// lib/result.mjs: the words of result.md and the evidence, built from what was read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { refusalNote, NO_MAP_NOTE, GITHUB_BUSY_NOTE, CRASH_NOTE, buildEvidence, resultMarkdown } from '../lib/result.mjs';
import { evidenceBlock } from '../lib/evidence.mjs';

const map = JSON.parse(readFileSync(new URL('./fixtures/checked-map.json', import.meta.url), 'utf8'));
const EXAMPLE = 'https://github.com/expressjs/express';
const REASONS = ['no-link', 'other-host', 'many-repos', 'not-found', 'empty', 'truncated', 'too-little-code'];

// A tree whose per-part counts match the fixture's fileCount: files named by a part, and files under its folders.
const tree = [
  ...map.parts.flatMap((p) => {
    const named = p.paths.filter((x) => x.type === 'file').map((x) => x.path);
    const dir = p.paths.find((x) => x.type === 'dir')?.path;
    const extra = dir ? Array.from({ length: p.fileCount - named.length }, (_, i) => `${dir}/extra${i}.js`) : [];
    return [...named, ...extra].map((path) => ({ path, type: 'file', size: 10 }));
  }),
  { path: 'src/routes', type: 'dir', size: 0 },
  { path: 'src/lib', type: 'dir', size: 0 },
  { path: 'src/db', type: 'dir', size: 0 },
  { path: 'test', type: 'dir', size: 0 },
];
const sources = [
  { path: 'src/server.js', text: "import x;\napp.use('/cart',\n   cartRouter);\n" },
  { path: 'src/routes/cart.js', text: "import { saveItem, listItems } from '../db/store.js';\nimport { totalPrice } from '../lib/price.js';" },
  { path: 'test/cart.test.js', text: "import { totalPrice } from '../src/lib/price.js';" },
];
const goodReport = () => ({
  files: [{ name: 'map.html', bytes: 500 }, { name: 'poster.svg', bytes: 300 }, { name: 'poster.png', bytes: 900 }],
  png: { made: true, isPng: true, width: 2400, height: 1600 },
  svg: { width: 1200, height: 800, partBoxes: map.parts.length },
  page: {
    parsed: true,
    parts: map.parts.map((p) => ({ id: p.id, paths: p.paths, fileCount: p.fileCount })),
    links: map.links.map((l) => ({ from: l.from, to: l.to, evidencePath: l.evidencePath, evidenceQuote: l.evidenceQuote })),
    outside: [],
    panelOpens: true,
  },
  mermaid: { by: 'mermaid', ok: true, nodes: map.parts.length, error: null },
  mapJson: { parsed: true, parts: map.parts.length, partInfo: map.parts.map((p) => ({ id: p.id, paths: p.paths.length, fileCount: p.fileCount })) },
});
const build = (over = {}) => buildEvidence({ map, tree, sources: [...sources, { path: 'src/server.js', text: "app.use('/cart', cartRouter); import { cartRouter } from './routes/cart.js';" }], report: goodReport(), modelCalls: 2, githubRequests: 13, linksProposed: 5, ...over });
const check = (ev, start) => ev.checks.find((c) => c.name.startsWith(start));

test('each refusal has a heading, the example link, and says what to send', () => {
  for (const r of REASONS) {
    const note = refusalNote(r);
    assert.match(note, /^# \S/, r);
    assert.ok(note.includes(EXAMPLE), r);
    assert.ok(note.split('\n').filter(Boolean).length >= 3, r);
  }
  assert.equal(new Set(REASONS.map(refusalNote)).size, 7);
  assert.match(refusalNote('other-host'), /only public GitHub repos are read/i);
  assert.match(refusalNote('other-host'), /no map was made/i);
  assert.match(refusalNote('many-repos'), /one repo/i);
  assert.match(refusalNote('truncated'), /too large/i);
});

test('the fixed notes say what they must and carry no error text', () => {
  assert.match(NO_MAP_NOTE, /no reliable map/i);
  assert.match(GITHUB_BUSY_NOTE, /GitHub is not answering/);
  assert.match(GITHUB_BUSY_NOTE, /try again later/i);
  assert.match(CRASH_NOTE, /Something went wrong on our side/);
  assert.notEqual(CRASH_NOTE, NO_MAP_NOTE);
});

test('buildEvidence: facts come from the data, files from the report only', () => {
  const ev = build();
  const facts = Object.fromEntries(ev.facts.map((f) => [f.name, String(f.value)]));
  assert.equal(facts['Repo'], 'acme/tiny-shop');
  assert.equal(facts['Default branch'], 'main');
  assert.equal(facts['Commit'], map.commit.sha);
  assert.equal(facts['Commit date'], map.commit.date);
  assert.equal(facts['Files in the repo list'], String(tree.filter((e) => e.type === 'file').length));
  assert.equal(facts['Files read'], '4');
  assert.equal(facts['Parts'], String(map.parts.length));
  assert.equal(facts['Arrows kept of proposed'], `${map.links.length} of 5`);
  assert.equal(facts['Model calls'], '2');
  assert.equal(facts['GitHub requests'], '13');
  assert.deepEqual(ev.files, [{ path: 'map.html', bytes: 500 }, { path: 'poster.svg', bytes: 300 }, { path: 'poster.png', bytes: 900 }]);
  assert.equal(ev.checks.length, 10);
  assert.ok(ev.checks.every((c) => c.pass === true), JSON.stringify(ev.checks));
  assert.match(evidenceBlock(ev), /Facts \(10\):/);
});

test('the eight checks use the design wording and numbers', () => {
  const ev = build();
  const nPaths = map.parts.reduce((n, p) => n + p.paths.length, 0);
  assert.equal(ev.checks[0].name, `every file path in map.html exists in the repo at this commit (${nPaths} of ${nPaths})`);
  assert.equal(ev.checks[1].name, `every arrow's quoted line is in the file it names (${map.links.length} of ${map.links.length})`);
  assert.equal(ev.checks[2].name, `map.html holds ${map.parts.length} parts, the same as map.json`);
  assert.equal(ev.checks[3].name, 'map.html loads nothing from another site');
  assert.equal(ev.checks[4].name, "map.html opens a part's panel in headless Chrome");
  assert.equal(ev.checks[5].name, 'poster.png is a PNG, 2400 x 1600 pixels, at least 1200 wide');
  assert.equal(ev.checks[6].name, `poster.svg holds ${map.parts.length} part boxes`);
  assert.equal(ev.checks[7].name, `architecture.mmd parses as Mermaid and holds ${map.parts.length} nodes`);
});

test('a path that is not in the tree fails the paths check', () => {
  const r = goodReport();
  r.page.parts[0].paths = [...r.page.parts[0].paths, { path: 'src/made-up.js' }];
  const c = check(build({ report: r }), 'every file path');
  assert.equal(c.pass, false);
  assert.match(c.name, /\(\d+ of \d+\)/);
});

test('a quote that is not in the source fails the quotes check; white space is folded', () => {
  const r = goodReport();
  r.page.links[0].evidenceQuote = 'this line is nowhere';
  const c = check(build({ report: r }), "every arrow's");
  assert.equal(c.pass, false);
  assert.match(c.name, new RegExp(`\\(${map.links.length - 1} of ${map.links.length}\\)`));
  const folded = check(build(), "every arrow's");
  assert.equal(folded.pass, true);
});

test('an arrow naming a file that was not read fails', () => {
  const r = goodReport();
  r.page.links[0].evidencePath = 'src/unread.js';
  assert.equal(check(build({ report: r }), "every arrow's").pass, false);
});

test('the other checks fail from what was read back', () => {
  const cases = [
    ['map.html holds', (r) => { r.page.parts.pop(); }],
    ['map.html loads nothing', (r) => { r.page.outside = ['src="https://x.test/a.js"']; }],
    ["map.html opens", (r) => { r.page.panelOpens = null; }],
    ['poster.png is a PNG', (r) => { r.png.isPng = false; }],
    ['poster.png is a PNG', (r) => { r.png.width = 1199; }],
    ['poster.svg holds', (r) => { r.svg.partBoxes = 0; }],
    ['architecture.mmd', (r) => { r.mermaid.ok = false; }],
  ];
  for (const [start, mutate] of cases) {
    const r = goodReport();
    mutate(r);
    assert.equal(check(build({ report: r }), start).pass, false, start);
  }
});

test('a page that could not be read fails every page check; nothing is invented', () => {
  const r = goodReport();
  r.page = { parsed: false, parts: [], links: [], outside: [], panelOpens: null };
  const ev = build({ report: r });
  for (const start of ['every file path', "every arrow's", 'map.html holds', 'map.html loads', 'map.html opens']) assert.equal(check(ev, start).pass, false, start);
});

test('without Mermaid the check is named as the emitter\'s line grammar', () => {
  const r = goodReport();
  r.mermaid.by = 'grammar';
  const c = ev8(build({ report: r }));
  assert.doesNotMatch(c.name, /parses as Mermaid/);
  assert.match(c.name, /line grammar/);
  assert.equal(c.pass, true);
});
const ev8 = (ev) => ev.checks[7];

test('a file not on disk is not listed', () => {
  const r = goodReport();
  r.files = [{ name: 'map.html', bytes: 500 }];
  assert.deepEqual(build({ report: r }).files, [{ path: 'map.html', bytes: 500 }]);
});

test('resultMarkdown: repo, commit link, summary, table, usage, limits, files read, evidence fence', () => {
  const evidenceText = evidenceBlock(build());
  const md = resultMarkdown({ map, tree, evidenceText });
  assert.match(md, /acme\/tiny-shop/);
  assert.ok(md.includes(`https://github.com/acme/tiny-shop/commit/${map.commit.sha}`));
  assert.ok(md.includes(map.summary));
  assert.match(md, /\| Part \| Kind \| Files in part \| Paths shown in the map \|/);
  for (const p of map.parts) assert.ok(md.includes(`| ${p.name} | ${p.kind} | ${p.fileCount} | ${p.paths.length} |`), p.name);
  assert.match(md, /Files in part.*counted from the repo's file list/s);
  assert.match(md, /map\.html lists only the paths .* not every file of a part/s);
  assert.match(md, /map\.html/);
  assert.match(md, /README-snippet\.md/);
  assert.match(md, /not from every file/);
  for (const f of map.filesRead) assert.ok(md.includes(f), f);
  assert.ok(md.includes('```\n' + evidenceText + '\n```'));
});

test('text from the repo or the model cannot break the table or the fence', () => {
  const evil = structuredClone(map);
  evil.parts[0].name = 'a | b\n| c ```';
  evil.parts[0].kind = 'x|y';
  evil.summary = '```\n# Injected\n';
  const md = resultMarkdown({ map: evil, tree, evidenceText: 'EVIDENCE\n```\nbreak out\n```' });
  const tableRows = md.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| ---'));
  for (const row of tableRows) assert.equal(row.replace(/\\\|/g, '').split('|').length, 6, row);
  assert.ok(!md.split('\n').some((l) => l === '# Injected'));
  const lines = md.split('\n');
  const open = lines.findIndex((l) => /^`{4,}$/.test(l));
  assert.ok(open > 0, 'the evidence fence is longer than any run of backticks inside');
  assert.ok(lines.slice(open + 1).some((l) => l === lines[open]));
});

test('the counts check reads both files back and ties the parts to the repo total', () => {
  const ev = build();
  const total = tree.filter((e) => e.type === 'file').length;
  const c = ev.checks.find((x) => x.name.startsWith('files per part'));
  assert.ok(c, 'check exists');
  assert.equal(c.pass, true);
  assert.match(c.name, new RegExp(`add up to the repo's ${total} files`));
  const mismatch = goodReport();
  mismatch.mapJson.partInfo[0].fileCount += 1;
  assert.equal(build({ report: mismatch }).checks.find((x) => x.name.startsWith('files per part')).pass, false);
  const html = goodReport();
  html.page.parts[1].fileCount += 5;
  assert.equal(build({ report: html }).checks.find((x) => x.name.startsWith('files per part')).pass, false);
});

test('the shown-paths check compares map.html and map.json with the table', () => {
  const c0 = (ev) => ev.checks.find((x) => x.name.startsWith('paths shown per part'));
  const nPaths = map.parts.reduce((n, p) => n + p.paths.length, 0);
  assert.match(c0(build()).name, new RegExp(`${nPaths} paths in ${map.parts.length} parts`));
  assert.equal(c0(build()).pass, true);
  const r = goodReport();
  r.page.parts[0].paths = r.page.parts[0].paths.slice(0, 0);
  assert.equal(c0(build({ report: r })).pass, false);
});

test('files outside every part get their own row so the table adds up to the repo', () => {
  const extra = [...tree, { path: 'LICENSE', type: 'file', size: 5 }];
  const md = resultMarkdown({ map, tree: extra, evidenceText: 'E' });
  assert.match(md, /\| Not in any part \| - \| 1 \| - \|/);
});

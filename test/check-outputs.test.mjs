import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { layoutMap } from '../lib/layout.mjs';
import { mapPage } from '../lib/page.mjs';
import { posterSvg } from '../lib/svg.mjs';
import { mermaidDiagram, readmeSnippet } from '../lib/mermaid.mjs';
import { findChrome } from '../local/find-chrome.mjs';

const SCRIPT = new URL('../scripts/check-outputs.mjs', import.meta.url).pathname;
const map = JSON.parse(readFileSync(new URL('./fixtures/checked-map.json', import.meta.url), 'utf8'));
const chrome = findChrome();
const NO_CHROME = '/nonexistent/chrome';

function setup({ page, diagram, skip = [] } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-outputs-'));
  const output = join(root, 'output');
  const work = join(root, 'work');
  mkdirSync(output);
  mkdirSync(work);
  const layout = layoutMap(map);
  const files = {
    'map.html': page ?? mapPage(map, layout),
    'poster.svg': posterSvg(map, layout),
    'architecture.mmd': diagram ?? mermaidDiagram(map),
    'README-snippet.md': readmeSnippet(map),
    'map.json': JSON.stringify(map),
  };
  for (const [name, text] of Object.entries(files)) if (!skip.includes(name)) writeFileSync(join(output, name), text);
  return { root, output, work };
}

function run({ output, work }, chromePath) {
  const args = [SCRIPT, '--output', output, '--work', work];
  const env = { ...process.env };
  if (chromePath === NO_CHROME) args.push('--chrome', NO_CHROME);
  else env.CHROME_PATH = chromePath;
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', env, timeout: 240000 });
  const last = r.stdout.trim().split('\n').pop();
  return { status: r.status, report: JSON.parse(last), stdout: r.stdout };
}

test('without Chrome: reads every output back', () => {
  const dirs = setup();
  const { status, report, stdout } = run(dirs, NO_CHROME);
  assert.equal(status, 0);
  assert.equal(report.chrome, false);
  for (const f of report.files) assert.equal(f.bytes, statSync(join(dirs.output, f.name)).size);
  assert.deepEqual(report.files.map((f) => f.name).sort(), ['README-snippet.md', 'architecture.mmd', 'map.html', 'map.json', 'poster.svg']);
  assert.deepEqual(report.page.parts, map.parts.map((p) => ({ id: p.id, paths: p.paths, fileCount: p.fileCount })));
  assert.equal(report.page.parsed, true);
  assert.equal(report.page.links.length, map.links.length);
  assert.deepEqual(report.page.outside, []);
  assert.equal(report.page.panelOpens, null);
  assert.equal(report.svg.partBoxes, map.parts.length);
  assert.ok(report.svg.width > 0 && report.svg.height > 0);
  assert.equal(report.mapJson.parts, map.parts.length);
  assert.equal(report.mapJson.parsed, true);
  assert.equal(report.mermaid.by, 'grammar');
  assert.equal(report.mermaid.ok, true);
  assert.equal(report.mermaid.nodes, map.parts.length);
  assert.equal(report.png.made, false);
  assert.ok(!stdout.includes('<svg'), 'never prints file contents');
  rmSync(dirs.root, { recursive: true });
});

test('without Chrome: an outside address is reported', () => {
  const page = mapPage(map, layoutMap(map)).replace('</body>', '<img src="http://example.com/x.png"></body>');
  const dirs = setup({ page });
  const { report } = run(dirs, NO_CHROME);
  assert.ok(report.page.outside.length >= 1);
  assert.ok(report.page.outside.some((s) => s.includes('http://example.com/x.png')));
  rmSync(dirs.root, { recursive: true });
});

test('without Chrome: a broken diagram line fails the check', () => {
  const dirs = setup({ diagram: mermaidDiagram(map) + '\nthis is not mermaid' });
  const { status, report } = run(dirs, NO_CHROME);
  assert.equal(status, 0);
  assert.equal(report.mermaid.ok, false);
  assert.ok(report.mermaid.error);
  rmSync(dirs.root, { recursive: true });
});

test('a missing map.html is reported, not thrown', () => {
  const dirs = setup({ skip: ['map.html'] });
  const { status, report } = run(dirs, NO_CHROME);
  assert.equal(status, 0);
  assert.equal(report.page.parsed, false);
  assert.deepEqual(report.page.parts, []);
  assert.ok(!report.files.some((f) => f.name === 'map.html'));
  rmSync(dirs.root, { recursive: true });
});

test('bad arguments exit 1', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '--bogus'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
});

test('with Chrome: PNG, panel and mermaid parse', { skip: chrome ? false : 'Chrome not found' }, () => {
  const dirs = setup();
  const { status, report } = run(dirs, chrome);
  assert.equal(status, 0);
  assert.equal(report.chrome, true);
  assert.equal(report.png.made, true);
  assert.equal(report.png.isPng, true);
  assert.equal(report.png.width, report.svg.width * 2);
  assert.equal(report.png.height, report.svg.height * 2);
  assert.equal(report.page.panelOpens, true);
  assert.equal(report.mermaid.by, 'mermaid');
  assert.equal(report.mermaid.ok, true);
  assert.equal(report.mermaid.nodes, map.parts.length);
  assert.ok(report.files.some((f) => f.name === 'poster.png'));
  rmSync(dirs.root, { recursive: true });
});

test('with Chrome: a diagram mermaid cannot parse is not ok', { skip: chrome ? false : 'Chrome not found' }, () => {
  const dirs = setup({ diagram: 'flowchart TD\np1["A"]\np1 --> --> p2' });
  const { report } = run(dirs, chrome);
  assert.equal(report.mermaid.by, 'mermaid');
  assert.equal(report.mermaid.ok, false);
  rmSync(dirs.root, { recursive: true });
});

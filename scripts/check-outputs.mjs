#!/usr/bin/env node
// Step 8 of DESIGN.md: shoots poster.svg to poster.png and reads every output back. Run with run_command on the
// workspace machine. Imports only Node's own modules and this agent's lib files. Prints one JSON object as the last
// line of stdout and never prints file contents. A check that cannot run is false or null; the others go on.
import { existsSync, readFileSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { jobPaths } from '../lib/paths.mjs';
import { checkMermaidLines } from '../lib/mermaid.mjs';

const START_LIMIT_MS = 60000;
const NAMES = ['map.html', 'poster.svg', 'poster.png', 'architecture.mmd', 'README-snippet.md', 'map.json'];

function parseArgs(argv) {
  const paths = jobPaths();
  const opts = { output: paths.output, work: paths.work, chrome: undefined };
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--output', '--work', '--chrome'].includes(flag) || !value) return null;
    opts[flag.slice(2)] = value;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
if (!opts) {
  console.error('Usage: node scripts/check-outputs.mjs [--output <dir>] [--work <dir>] [--chrome <path>]');
  process.exit(1);
}

const attempt = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const readText = (path) => attempt(() => readFileSync(path, 'utf8'), null);
const out = (name) => join(opts.output, name);

const chromePath = opts.chrome ?? process.env.CHROME_PATH ?? '/usr/bin/google-chrome';
const hasChrome = existsSync(chromePath);
attempt(() => mkdirSync(opts.work, { recursive: true }));

let runNo = 0;
/** Runs Chrome once; returns { ok, stdout }. Each start gets a fresh profile folder and a time limit. */
function chrome(args) {
  if (!hasChrome) return { ok: false, stdout: '' };
  const profile = join(opts.work, `chrome-profile-${process.pid}-${++runNo}`);
  try {
    const r = spawnSync(chromePath, ['--headless', '--no-sandbox', '--disable-gpu', `--user-data-dir=${profile}`, ...args], {
      encoding: 'utf8', timeout: START_LIMIT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { ok: r.status === 0 && !r.error, stdout: r.stdout ?? '' };
  } catch {
    return { ok: false, stdout: '' };
  } finally {
    attempt(() => rmSync(profile, { recursive: true, force: true }));
  }
}

const report = {
  chrome: hasChrome,
  files: [],
  png: { made: false, isPng: false, width: null, height: null },
  svg: { width: null, height: null, partBoxes: 0 },
  page: { parsed: false, parts: [], links: [], outside: [], panelOpens: null },
  mermaid: { by: 'grammar', ok: false, nodes: 0, error: null },
  mapJson: { parsed: false, parts: 0, partInfo: [] },
};

// svg first: the PNG needs its size.
const svg = readText(out('poster.svg'));
if (svg !== null) {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? '';
  const num = (n) => {
    const m = new RegExp(`\\s${n}="([\\d.]+)(?:px)?"`).exec(root);
    return m ? Number(m[1]) : null;
  };
  report.svg.width = num('width');
  report.svg.height = num('height');
  report.svg.partBoxes = (svg.match(/<g\b[^>]*\sdata-part="/g) ?? []).length;
}

// (1) the PNG
attempt(() => {
  const { width, height } = report.svg;
  if (!hasChrome || !width || !height) return;
  const png = out('poster.png');
  attempt(() => rmSync(png, { force: true }));
  chrome([`--screenshot=${png}`, `--window-size=${Math.ceil(width)},${Math.ceil(height)}`, '--force-device-scale-factor=2', '--hide-scrollbars', pathToFileURL(out('poster.svg')).href]);
  report.png.made = existsSync(png) && statSync(png).size > 0;
});

// (2) sizes, and the PNG's header
attempt(() => {
  for (const name of NAMES) {
    const bytes = attempt(() => statSync(out(name)).size, null);
    if (bytes !== null) report.files.push({ name, bytes });
  }
  const buf = attempt(() => readFileSync(out('poster.png')), null);
  if (buf) {
    report.png.isPng = buf.length >= 24 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) && buf.subarray(12, 16).toString('latin1') === 'IHDR';
    if (report.png.isPng) {
      report.png.width = buf.readUInt32BE(16);
      report.png.height = buf.readUInt32BE(20);
    }
  }
});

// (3) the page, read as text
attempt(() => {
  const html = readText(out('map.html'));
  if (html === null) return;
  const dataRe = /<script\b[^>]*\bid="map-data"[^>]*>([\s\S]*?)<\/script>/;
  const data = attempt(() => JSON.parse(dataRe.exec(html)[1]), null);
  if (data) {
    report.page.parsed = true;
    report.page.parts = (data.parts ?? []).map((p) => ({ id: p.id, paths: p.paths ?? [], fileCount: p.fileCount }));
    report.page.links = (data.links ?? []).map((l) => ({ from: l.from, to: l.to, evidencePath: l.evidencePath, evidenceQuote: l.evidenceQuote }));
  }
  const rest = html.replace(dataRe, '');
  const found = new Set();
  const patterns = [
    /\bsrc\s*=\s*["']?\s*https?:[^\s"'>]*/gi,
    /<link\b[^>]*https?:[^>]*>/gi,
    /\burl\(\s*["']?\s*https?:[^\s"')]*/gi,
    /@import\s+(?:url\(\s*)?["']?\s*https?:[^\s"')]*/gi,
  ];
  for (const re of patterns) for (const m of rest.matchAll(re)) found.add(m[0].slice(0, 200));
  report.page.outside = [...found];
});

// (4) the panel opens from the address
attempt(() => {
  if (!hasChrome || !existsSync(out('map.html'))) return;
  const r = chrome(['--dump-dom', '--virtual-time-budget=4000', `${pathToFileURL(out('map.html')).href}#part=p1`]);
  report.page.panelOpens = r.ok ? r.stdout.includes('data-open-part="p1"') : null;
});

// (7 first, cheap) map.json
attempt(() => {
  const text = readText(out('map.json'));
  const parsed = text === null ? null : attempt(() => JSON.parse(text), null);
  if (parsed) {
    report.mapJson.parsed = true;
    report.mapJson.parts = Array.isArray(parsed.parts) ? parsed.parts.length : 0;
    report.mapJson.partInfo = (Array.isArray(parsed.parts) ? parsed.parts : []).map((p) => ({ id: p.id, paths: (p.paths ?? []).length, fileCount: p.fileCount }));
  }
});

// (6) the diagram
attempt(() => {
  const text = readText(out('architecture.mmd'));
  if (text === null) {
    report.mermaid.error = 'architecture.mmd is missing';
    return;
  }
  const lines = checkMermaidLines(text);
  report.mermaid.nodes = lines.nodes;
  const here = dirname(fileURLToPath(import.meta.url));
  let dir = here;
  let bundle = null;
  for (let i = 0; i < 6 && !bundle; i++, dir = dirname(dir)) {
    const p = join(dir, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js');
    if (existsSync(p)) bundle = p;
  }
  if (hasChrome && bundle) {
    const marker = 'MERMAID-RESULT:';
    const json = JSON.stringify(text).replace(/</g, '\\u003c');
    const page = join(opts.work, 'check-mermaid.html');
    writeFileSync(page, `<!doctype html><meta charset="utf-8"><body><pre id="r">pending</pre>
<script src="${pathToFileURL(bundle).href}"></script>
<script>
var text = ${json};
var r = document.getElementById('r');
try {
  mermaid.parse(text).then(function () { r.textContent = '${marker}ok'; },
    function (e) { r.textContent = '${marker}' + ((e && e.constructor && e.constructor.name) || 'Error'); });
} catch (e) { r.textContent = '${marker}' + ((e && e.constructor && e.constructor.name) || 'Error'); }
</script></body>`);
    const dom = chrome(['--dump-dom', '--virtual-time-budget=4000', pathToFileURL(page).href]);
    const m = new RegExp(`${marker}([A-Za-z0-9_$]+)`).exec(dom.ok ? dom.stdout : '');
    if (m) {
      report.mermaid.by = 'mermaid';
      report.mermaid.ok = m[1] === 'ok' && lines.ok;
      report.mermaid.error = m[1] === 'ok' ? (lines.ok ? null : `bad line: ${String(lines.badLine).slice(0, 80)}`) : m[1];
      return;
    }
  }
  report.mermaid.ok = lines.ok;
  report.mermaid.error = lines.ok ? null : `bad line: ${String(lines.badLine).slice(0, 80)}`;
});

// (5) the part boxes were counted with the svg read above
console.log(JSON.stringify(report));

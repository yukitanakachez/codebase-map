// Step 7 of DESIGN.md: box and arrow positions. No measuring: widths come from a fixed table.
import dagre from '@dagrejs/dagre';

const MIN_WIDTH = 1200;
const MAX_WIDTH = 2400;
const MARGIN = 40;
const BOX_H = 60;

// Width of a character in units of the font size (about Helvetica/Arial).
const NARROW = 'fijlrt.,:;\'|!()[]{}/\\ -I';
const WIDE = 'mwMW@%';
function charWidth(ch) {
  if (ch === '…') return 1;
  if (ch >= 'A' && ch <= 'Z') return ch === 'M' || ch === 'W' ? 0.9 : ch === 'I' ? 0.28 : 0.68;
  if (WIDE.includes(ch)) return ch === '@' || ch === '%' ? 0.95 : 0.8;
  if (NARROW.includes(ch)) return 0.3;
  if (ch.charCodeAt(0) > 0x2e80) return 1.05; // wide scripts
  return 0.56;
}

export function textWidth(text, fontSize) {
  let w = 0;
  for (const ch of String(text ?? '')) w += charWidth(ch);
  return w * fontSize;
}

export function fitText(text, maxWidth, fontSize) {
  const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
  if (textWidth(chars.join(''), fontSize) <= maxWidth) return chars.join('');
  while (chars.length > 0 && textWidth(chars.join('') + '…', fontSize) > maxWidth) chars.pop();
  return chars.join('').trimEnd() + '…';
}

// Tighter and tighter settings, tried in order until the layout fits in MAX_WIDTH. labelMax is the widest an
// arrow label may be in the layout (0: labels take no room); the last try is the guaranteed one.
const TRIES = [
  { boxW: 220, nodesep: 50, ranksep: 80, edgesep: 10, labelMax: 160 },
  { boxW: 220, nodesep: 24, ranksep: 60, edgesep: 10, labelMax: 100 },
  { boxW: 220, nodesep: 10, ranksep: 50, edgesep: 6, labelMax: 60 },
  { boxW: 180, nodesep: 10, ranksep: 50, edgesep: 4, labelMax: 40 },
  { boxW: 150, nodesep: 8, ranksep: 50, edgesep: 2, labelMax: 0 },
  { boxW: 120, nodesep: 8, ranksep: 50, edgesep: 2, labelMax: 0 },
  { boxW: 90, nodesep: 6, ranksep: 50, edgesep: 1, labelMax: 0 },
];

function run(map, { boxW, nodesep, ranksep, edgesep, labelMax }) {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: 'TB', nodesep, ranksep, edgesep, marginx: 0, marginy: 0 });
  g.setDefaultEdgeLabel(() => ({}));
  const ids = new Set();
  for (const p of map.parts) {
    ids.add(p.id);
    g.setNode(p.id, { width: boxW, height: BOX_H });
  }
  map.links.forEach((l, i) => {
    if (l.from === l.to || !ids.has(l.from) || !ids.has(l.to)) return;
    const label = fitText(l.label, labelMax > 0 ? 160 : 48, 11); // no room reserved: keep the drawn label short
    const room = labelMax > 0 ? Math.min(textWidth(label, 11) + 8, labelMax + 8) : 0;
    g.setEdge(l.from, l.to, { label, width: room, height: room ? 16 : 0, labelpos: 'c' }, `e${i}`);
  });
  dagre.layout(g);
  return g;
}

export function layoutMap(map) {
  let g;
  let cfg;
  let size;
  for (cfg of TRIES) {
    g = run(map, cfg);
    size = g.graph();
    if (size.width + 2 * MARGIN <= MAX_WIDTH) break;
  }
  const gw = size.width ?? 0;
  const gh = size.height ?? 0;
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.ceil(gw + 2 * MARGIN)));
  const dx = Math.max(0, Math.round((width - gw) / 2));
  const dy = MARGIN;
  const r = (n) => Math.round(n * 10) / 10;

  const boxes = map.parts.map((p) => {
    const n = g.node(p.id);
    const count = Number(p.fileCount) || 0;
    return {
      id: p.id,
      kind: p.kind,
      label: fitText(p.name, cfg.boxW - 20, 14),
      sub: fitText(`${count} ${count === 1 ? 'file' : 'files'}`, cfg.boxW - 20, 11),
      x: r(n.x - n.width / 2 + dx),
      y: r(n.y - n.height / 2 + dy),
      w: n.width,
      h: n.height,
    };
  });

  const arrows = [];
  for (const e of g.edges()) {
    const ed = g.edge(e);
    const pts = ed.points.map((p) => ({ x: r(p.x + dx), y: r(p.y + dy) }));
    // dagre gives x and y only to an edge whose label has room; otherwise use the middle of the arrow.
    const m = pts.length >> 1;
    const mid = pts.length % 2 ? pts[m] : { x: (pts[m - 1].x + pts[m].x) / 2, y: (pts[m - 1].y + pts[m].y) / 2 };
    const hasXY = Number.isFinite(ed.x) && Number.isFinite(ed.y);
    arrows.push({
      from: e.v,
      to: e.w,
      label: ed.label,
      points: pts,
      labelX: hasXY ? r(ed.x + dx) : r(mid.x),
      labelY: hasXY ? r(ed.y + dy) : r(mid.y),
    });
  }
  return { width, height: Math.ceil(gh + 2 * MARGIN), boxes, arrows };
}

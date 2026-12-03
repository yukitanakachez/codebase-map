// The poster: the layout as a still SVG picture. Every text goes through escapeHtml.
import { escapeHtml as esc } from './escape.mjs';
import { KINDS } from './kinds.mjs';
import { fitText, textWidth } from './layout.mjs';

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const HEADER = 90;
const LEGEND_H = 50;
const FOOT_H = 40;

const num = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
const kindOf = (id) => KINDS.find((k) => k.id === id) ?? KINDS[KINDS.length - 1];

function arrowPath(points) {
  if (points.length < 2) return '';
  return points.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)} ${num(p.y)}`).join(' ');
}

export function posterSvg(map, layout) {
  const { width } = layout;
  const height = HEADER + layout.height + LEGEND_H + FOOT_H;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${esc(FONT)}">`);
  out.push(`<defs><marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#4b5563"/></marker></defs>`);
  out.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="#ffffff"/>`);
  out.push(`<text x="40" y="50" font-size="30" font-weight="700" fill="#111827">${esc(fitText(map.repo?.fullName, width - 80, 30))}</text>`);
  out.push(`<text x="40" y="78" font-size="15" fill="#4b5563">${esc(fitText(map.summary, width - 80, 15))}</text>`);

  out.push(`<g transform="translate(0 ${HEADER})">`);
  out.push('<g fill="none" stroke="#6b7280" stroke-width="1.5">');
  for (const a of layout.arrows) {
    out.push(`<path d="${arrowPath(a.points)}" marker-end="url(#arrowhead)"/>`);
  }
  out.push('</g>');
  for (const a of layout.arrows) {
    if (!a.label) continue;
    const w = textWidth(a.label, 11) + 8;
    out.push(`<rect x="${num(a.labelX - w / 2)}" y="${num(a.labelY - 9)}" width="${num(w)}" height="16" rx="3" fill="#ffffff" fill-opacity="0.9"/>`);
    out.push(`<text x="${num(a.labelX)}" y="${num(a.labelY + 3)}" font-size="11" text-anchor="middle" fill="#374151">${esc(a.label)}</text>`);
  }
  for (const b of layout.boxes) {
    const k = kindOf(b.kind);
    const cx = num(b.x + b.w / 2);
    out.push(`<g data-part="${esc(b.id)}">`);
    out.push(`<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="8" fill="${k.fill}" stroke="${k.stroke}" stroke-width="2"/>`);
    out.push(`<text x="${cx}" y="${num(b.y + b.h / 2 - 3)}" font-size="14" font-weight="600" text-anchor="middle" fill="#111827">${esc(b.label)}</text>`);
    out.push(`<text x="${cx}" y="${num(b.y + b.h / 2 + 16)}" font-size="11" text-anchor="middle" fill="#374151">${esc(b.sub)}</text>`);
    out.push('</g>');
  }
  out.push('</g>');

  // Legend: only the kinds in use.
  const used = new Set(map.parts.map((p) => p.kind));
  let lx = 40;
  const ly = HEADER + layout.height + 10;
  out.push('<g>');
  for (const k of KINDS) {
    if (!used.has(k.id)) continue;
    out.push(`<rect x="${lx}" y="${ly}" width="16" height="16" rx="3" fill="${k.fill}" stroke="${k.stroke}" stroke-width="1.5"/>`);
    out.push(`<text x="${lx + 24}" y="${ly + 13}" font-size="13" fill="#374151">${esc(k.label)}</text>`);
    lx += 24 + Math.ceil(textWidth(k.label, 13)) + 24;
  }
  out.push('</g>');

  const commit = `Commit ${map.commit?.short ?? ''}${map.commit?.date ? ` · ${map.commit.date}` : ''}`;
  out.push(`<text x="40" y="${height - 16}" font-size="12" fill="#6b7280">${esc(commit)}</text>`);
  out.push('</svg>');
  return out.join('\n') + '\n';
}

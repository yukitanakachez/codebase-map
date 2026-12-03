// map.html: the interactive map as one self-contained file. No other site is asked for anything.
// Static text from the repo or the model goes through escapeHtml; the script builds the panel with DOM calls
// and textContent only. The map data sits in one JSON tag with <, >, & and U+2028/9 written as \u escapes.
import { escapeHtml as esc } from './escape.mjs';
import { KINDS } from './kinds.mjs';
import { fileLink, commitLink } from './links.mjs';
import { fitText } from './layout.mjs';

const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const num = (n) => (Number.isFinite(n) ? Math.round(n * 10) / 10 : 0);
const kindOf = (id) => KINDS.find((k) => k.id === id) ?? KINDS[KINDS.length - 1];

function safeJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function kindCss() {
  const light = KINDS.map((k) => `.k-${k.id} rect{fill:${k.fill};stroke:${k.stroke}}.sw-${k.id}{background:${k.fill};border-color:${k.stroke}}`).join('\n');
  const dark = KINDS.map((k) => `.k-${k.id} rect{fill:${k.darkFill};stroke:${k.darkStroke}}.sw-${k.id}{background:${k.darkFill};border-color:${k.darkStroke}}`).join('\n');
  return { light, dark };
}

const CSS = (k) => `
${k.light}
:root{--bg:#fff;--fg:#111827;--mute:#4b5563;--line:#d1d5db;--bar:#f3f4f6;--link:#1d4ed8;--arrow:#6b7280;--boxfg:#111827}
@media (prefers-color-scheme: dark){:root{--bg:#111318;--fg:#e5e7eb;--mute:#9ca3af;--line:#374151;--bar:#1b1f27;--link:#93c5fd;--arrow:#9ca3af;--boxfg:#f9fafb}
${k.dark}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:${FONT};font-size:15px;line-height:1.45}
a{color:var(--link)}
header{display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;padding:10px 16px;background:var(--bar);border-bottom:1px solid var(--line)}
header h1{font-size:18px;margin:0}
header .meta{color:var(--mute);font-size:13px}
header input{margin-left:auto;min-width:200px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg);font:inherit}
.summary{margin:0;padding:8px 16px;color:var(--mute)}
main{display:flex;align-items:stretch;min-height:420px;height:68vh}
#stage{position:relative;flex:1;min-width:0;border-bottom:1px solid var(--line);overflow:hidden}
#map{width:100%;height:100%;display:block;cursor:grab;touch-action:none}
#map.drag{cursor:grabbing}
.zoom{position:absolute;right:12px;top:12px;display:flex;gap:6px}
.zoom button{min-width:36px;height:32px;border:1px solid var(--line);border-radius:6px;background:var(--bar);color:var(--fg);font:inherit;cursor:pointer}
.box{cursor:pointer}
.box rect{stroke-width:1.5}
.box text{fill:var(--boxfg);font-family:${FONT}}
.box:focus{outline:none}
.box:focus rect,.box.sel rect{stroke-width:3.5}
.box.dim,.arrow.dim{opacity:.22}
.edge{fill:none;stroke:var(--arrow);stroke-width:1.5}
.elabel{fill:var(--mute);font-size:11px;text-anchor:middle;font-family:${FONT}}
#panel{width:360px;max-width:45vw;overflow:auto;padding:14px 16px;border-left:1px solid var(--line);border-bottom:1px solid var(--line);background:var(--bg)}
#panel[hidden]{display:none}
#panel h2{margin:0 0 4px;font-size:18px}
#panel h3{margin:14px 0 4px;font-size:14px}
#panel ul{padding-left:18px;margin:4px 0}
#panel .kind{color:var(--mute);font-size:13px}
#panel code,#panel q{font-size:12px;word-break:break-word}
#panel .read{color:var(--mute);font-size:12px}
#panel button.close{float:right;border:1px solid var(--line);background:var(--bar);color:var(--fg);border-radius:6px;cursor:pointer}
.legend{display:flex;flex-wrap:wrap;gap:6px 14px;padding:8px 16px;font-size:13px;color:var(--mute)}
.sw{display:inline-block;width:12px;height:12px;border:1.5px solid;border-radius:3px;vertical-align:-2px;margin-right:4px}
#all{padding:8px 16px 40px;max-width:900px}
#all li{margin-bottom:12px}
#all .paths{margin:2px 0;font-size:13px}
@media (max-width:700px){main{flex-direction:column;height:auto}#stage{height:60vh}#panel{width:auto;max-width:none}}
`;

function svgMarkup(map, layout) {
  const out = [];
  const w = num(layout.width), h = num(layout.height);
  out.push(`<svg id="map" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" data-w="${w}" data-h="${h}" role="img" aria-label="${esc(`Map of ${map.repo.fullName}`)}">`);
  out.push('<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#6b7280"/></marker></defs>');
  out.push('<g id="world">');
  for (const a of layout.arrows) {
    const d = a.points.map((p, i) => `${i ? 'L' : 'M'}${num(p.x)} ${num(p.y)}`).join(' ');
    out.push(`<g class="arrow" data-from="${esc(a.from)}" data-to="${esc(a.to)}"><path class="edge" d="${d}" marker-end="url(#ah)"/>`);
    if (a.label) out.push(`<text class="elabel" x="${num(a.labelX)}" y="${num(a.labelY + 3)}">${esc(a.label)}</text>`);
    out.push('</g>');
  }
  for (const b of layout.boxes) {
    const cx = num(b.x + b.w / 2);
    const sub = b.sub ? `<text x="${cx}" y="${num(b.y + b.h - 12)}" font-size="11" text-anchor="middle">${esc(fitText(b.sub, b.w - 12, 11))}</text>` : '';
    out.push(`<g class="box k-${esc(kindOf(b.kind).id)}" data-part="${esc(b.id)}" tabindex="0" role="button" aria-label="${esc(`${b.label} (${kindOf(b.kind).label})`)}">`
      + `<rect x="${num(b.x)}" y="${num(b.y)}" width="${num(b.w)}" height="${num(b.h)}" rx="8"/>`
      + `<text x="${cx}" y="${num(b.y + 22)}" font-size="14" font-weight="700" text-anchor="middle">${esc(fitText(b.label, b.w - 12, 14))}</text>${sub}</g>`);
  }
  out.push('</g></svg>');
  return out.join('\n');
}

function listMarkup(map) {
  const items = map.parts.map((p) => {
    const paths = p.paths.map((x) => `<a href="${esc(fileLink(map, x.path, x.type))}" rel="noopener">${esc(x.path)}${x.type === 'dir' ? '/' : ''}</a>`).join(', ');
    return `<li data-list="${esc(p.id)}"><strong>${esc(p.name)}</strong> <span class="kind">(${esc(kindOf(p.kind).label)})</span><br>${esc(p.purpose)}<div class="paths">${paths}</div></li>`;
  });
  return `<ol id="parts-list">\n${items.join('\n')}\n</ol>`;
}

const SCRIPT = String.raw`
(function () {
  'use strict';
  var data = JSON.parse(document.getElementById('map-data').textContent);
  var svg = document.getElementById('map');
  var world = document.getElementById('world');
  var panel = document.getElementById('panel');
  var W = +svg.getAttribute('data-w'), H = +svg.getAttribute('data-h');
  var parts = Object.create(null);
  data.parts.forEach(function (p) { parts[p.id] = p; });

  function enc(p) {
    return String(p).split('/').map(function (s) { return encodeURIComponent(s).replace(/\(/g, '%28').replace(/\)/g, '%29'); }).join('/');
  }
  function link(path, type) {
    return 'https://github.com/' + data.repo.fullName + '/' + (type === 'dir' ? 'tree' : 'blob') + '/' + data.commit.sha + '/' + enc(path);
  }
  function el(tag, text, cls) {
    var e = document.createElement(tag);
    if (text != null) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }
  function anchor(text, href) {
    var a = el('a', text);
    a.href = href;
    a.rel = 'noopener';
    return a;
  }

  /* pan and zoom: a transform on the world group */
  var view = { k: 1, x: 0, y: 0 };
  function apply() { world.setAttribute('transform', 'translate(' + view.x + ' ' + view.y + ') scale(' + view.k + ')'); }
  function box() { var r = svg.getBoundingClientRect(); return { w: r.width || W, h: r.height || H }; }
  function fit() {
    var b = box(), k = Math.min(b.w / W, b.h / H, 1.5);
    view.k = k; view.x = (b.w / k - W) * k / 2; view.y = (b.h / k - H) * k / 2; apply();
  }
  function zoomAt(f, cx, cy) {
    var k = Math.max(0.1, Math.min(6, view.k * f)), r = k / view.k;
    view.x = cx - (cx - view.x) * r; view.y = cy - (cy - view.y) * r; view.k = k; apply();
  }
  function zoomCentre(f) { var b = box(); zoomAt(f, b.w / 2, b.h / 2); }
  svg.setAttribute('viewBox', '0 0 ' + (box().w) + ' ' + (box().h));
  window.addEventListener('resize', function () { var b = box(); svg.setAttribute('viewBox', '0 0 ' + b.w + ' ' + b.h); });
  document.getElementById('zoom-in').addEventListener('click', function () { zoomCentre(1.25); });
  document.getElementById('zoom-out').addEventListener('click', function () { zoomCentre(0.8); });
  document.getElementById('zoom-fit').addEventListener('click', fit);
  svg.addEventListener('wheel', function (e) {
    e.preventDefault();
    var r = svg.getBoundingClientRect();
    zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  var drag = null, moved = false;
  svg.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y }; moved = false;
  });
  window.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) { moved = true; svg.classList.add('drag'); }
    if (moved) { view.x = drag.vx + dx; view.y = drag.vy + dy; apply(); }
  });
  window.addEventListener('pointerup', function () { drag = null; svg.classList.remove('drag'); });

  /* panel */
  var boxes = Array.prototype.slice.call(svg.querySelectorAll('.box'));
  function pathItem(x) {
    var li = el('li');
    li.appendChild(anchor(x.path + (x.type === 'dir' ? '/' : ''), link(x.path, x.type)));
    if (x.read) li.appendChild(el('span', ' \u2713 read by the job', 'read'));
    return li;
  }
  function arrowItem(l, other, dir) {
    var li = el('li');
    li.appendChild(el('strong', dir + ' ' + (parts[other] ? parts[other].name : other)));
    li.appendChild(document.createTextNode(': ' + l.label));
    li.appendChild(document.createElement('br'));
    li.appendChild(el('q', l.evidenceQuote));
    li.appendChild(document.createTextNode(' '));
    li.appendChild(anchor(l.evidencePath, link(l.evidencePath, 'file')));
    return li;
  }
  function openPart(id, focus) {
    var p = parts[id];
    if (!p) return;
    while (panel.firstChild) panel.removeChild(panel.firstChild);
    var close = el('button', 'Close', 'close');
    close.type = 'button';
    close.addEventListener('click', closePanel);
    panel.appendChild(close);
    panel.appendChild(el('h2', p.name));
    panel.appendChild(el('div', p.kind, 'kind'));
    panel.appendChild(el('p', p.purpose));
    panel.appendChild(el('h3', p.fileCount + ' files in this part; key paths shown (' + p.paths.length + ')'));
    var ul = el('ul');
    p.paths.forEach(function (x) { ul.appendChild(pathItem(x)); });
    panel.appendChild(ul);
    var outs = data.links.filter(function (l) { return l.from === id; });
    var ins = data.links.filter(function (l) { return l.to === id; });
    panel.appendChild(el('h3', 'Arrows out'));
    var uo = el('ul');
    outs.forEach(function (l) { uo.appendChild(arrowItem(l, l.to, 'to')); });
    if (!outs.length) uo.appendChild(el('li', 'none'));
    panel.appendChild(uo);
    panel.appendChild(el('h3', 'Arrows in'));
    var ui = el('ul');
    ins.forEach(function (l) { ui.appendChild(arrowItem(l, l.from, 'from')); });
    if (!ins.length) ui.appendChild(el('li', 'none'));
    panel.appendChild(ui);
    panel.hidden = false;
    panel.setAttribute('data-open-part', id);
    boxes.forEach(function (b) { b.classList.toggle('sel', b.getAttribute('data-part') === id); });
    if (focus) panel.scrollTop = 0;
    var want = '#part=' + encodeURIComponent(id);
    if (location.hash !== want) { try { history.replaceState(null, '', want); } catch (e) { /* file: pages may refuse */ } }
  }
  function closePanel() {
    panel.hidden = true;
    panel.removeAttribute('data-open-part');
    boxes.forEach(function (b) { b.classList.remove('sel'); });
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* ignore */ }
  }
  boxes.forEach(function (b) {
    var id = b.getAttribute('data-part');
    b.addEventListener('click', function () { if (!moved) openPart(id, true); });
    b.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPart(id, true); }
    });
  });

  /* search */
  var search = document.getElementById('search');
  function filter() {
    var q = search.value.trim().toLowerCase();
    var hit = {};
    data.parts.forEach(function (p) {
      var hay = [p.name, p.purpose].concat(p.paths.map(function (x) { return x.path; })).join('\n').toLowerCase();
      hit[p.id] = !q || hay.indexOf(q) !== -1;
    });
    boxes.forEach(function (b) { b.classList.toggle('dim', !hit[b.getAttribute('data-part')]); });
    Array.prototype.forEach.call(svg.querySelectorAll('.arrow'), function (a) {
      a.classList.toggle('dim', !(hit[a.getAttribute('data-from')] && hit[a.getAttribute('data-to')]));
    });
  }
  search.addEventListener('input', filter);

  /* the address: runs on load, no user action */
  function fromHash() {
    var m = /(?:^#|&)part=([^&]+)/.exec(location.hash);
    if (!m) return;
    var id;
    try { id = decodeURIComponent(m[1]); } catch (e) { return; }
    if (parts[id]) openPart(id, false);
  }
  window.addEventListener('hashchange', fromHash);
  fit();
  fromHash();
})();
`;

export function mapPage(map, layout) {
  const k = kindCss();
  const used = new Set(map.parts.map((p) => p.kind));
  const legend = KINDS.filter((x) => used.has(x.id)).map((x) => `<span><span class="sw sw-${x.id}"></span>${esc(x.label)}</span>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(map.repo.fullName)} – codebase map</title>
<style>${CSS(k)}</style>
</head>
<body>
<header>
<h1>${esc(map.repo.fullName)}</h1>
<span class="meta">commit <a href="${esc(commitLink(map))}" rel="noopener">${esc(map.commit.short)}</a> · ${esc(map.commit.date)}</span>
<input id="search" type="search" placeholder="Search parts, purposes, files" aria-label="Search parts">
</header>
<p class="summary">${esc(map.summary)}</p>
<main>
<div id="stage">
${svgMarkup(map, layout)}
<div class="zoom"><button id="zoom-in" type="button" aria-label="Zoom in">+</button><button id="zoom-out" type="button" aria-label="Zoom out">-</button><button id="zoom-fit" type="button">fit</button></div>
</div>
<aside id="panel" hidden aria-live="polite"></aside>
</main>
<div class="legend">${legend}</div>
<section id="all">
<h2>All parts</h2>
${listMarkup(map)}
</section>
<script type="application/json" id="map-data">${safeJson(map)}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

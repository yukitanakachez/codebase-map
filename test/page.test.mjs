import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mapPage } from '../lib/page.mjs';
import { layoutMap } from '../lib/layout.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/checked-map.json', import.meta.url), 'utf8'));
const build = (map = fixture) => mapPage(map, layoutMap(map));
const DATA_RE = /<script type="application\/json" id="map-data">([\s\S]*?)<\/script>/;
const scriptsOf = (html) => [...html.matchAll(/<script(?![^>]*application\/json)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

function evil() {
  const m = structuredClone(fixture);
  m.parts[0].purpose = '</script><script>alert(1)</script> & \u2028 \u2029 >';
  m.parts[1].name = '<img src=x onerror=1>';
  return m;
}

test('map-data JSON parses back to the map exactly', () => {
  const html = build();
  const m = html.match(DATA_RE);
  assert.ok(m);
  assert.deepEqual(JSON.parse(m[1]), fixture);
  const e = evil();
  const t = build(e).match(DATA_RE)[1];
  assert.ok(!/[<>&\u2028\u2029]/.test(t));
  assert.deepEqual(JSON.parse(t), e);
});

test('hostile text leaves one map-data tag and appears nowhere unescaped', () => {
  const html = build(evil());
  assert.equal(html.split('id="map-data"').length - 1, 1);
  assert.equal(html.split('<script').length - 1, 2);
  assert.equal(html.split('</script>').length - 1, 2);
  assert.ok(!html.includes('<script>alert(1)'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('</script><script>alert'));
  assert.ok(html.includes('&lt;img src=x onerror=1&gt;'));
});

test('asks no other site for anything', () => {
  const html = build();
  assert.ok(!/\bsrc\s*=\s*["']?https?:/i.test(html));
  assert.ok(!/<link\b/i.test(html));
  assert.ok(!/url\(\s*["']?https?:/i.test(html));
  assert.ok(!/@import/i.test(html));
  for (const m of html.matchAll(/\bhref="([^"]*)"/g)) {
    assert.ok(m[1].startsWith('https://github.com/acme/tiny-shop/'), m[1]);
  }
  const links = [...html.matchAll(/\bhref="(https:[^"]*)"/g)].map((m) => m[1]);
  assert.ok(links.length > 5);
  for (const l of links.filter((x) => /\/(blob|tree)\//.test(x))) {
    assert.match(l, /\/(blob|tree)\/4b825dc642cb6eb9a060e54bf8d69288fbee4904\//);
  }
});

test('every part is a box in the SVG and in the plain list', () => {
  const html = build();
  const svg = html.match(/<svg[\s\S]*?<\/svg>/)[0];
  const list = html.slice(html.indexOf('id="parts-list"'));
  for (const p of fixture.parts) {
    assert.ok(svg.includes(`data-part="${p.id}"`), p.id);
    assert.ok(list.includes(`data-list="${p.id}"`), p.id);
    assert.ok(list.includes(p.purpose));
  }
  assert.match(svg, /tabindex="0"/);
});

test('page has controls, dark mode, and only the script sets data-open-part', () => {
  const html = build();
  assert.match(html, /id="search"/);
  for (const id of ['zoom-in', 'zoom-out', 'zoom-fit']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(html.includes('prefers-color-scheme'));
  assert.ok(html.includes('acme/tiny-shop') && html.includes('4b825dc') && html.includes('2026-11-20'));
  assert.ok(!html.includes('data-open-part="'));
  const code = scriptsOf(html).join('\n');
  assert.ok(code.includes('data-open-part'));
  assert.ok(code.includes('textContent'));
  assert.ok(code.includes('noopener'));
  assert.ok(!/innerHTML/.test(code));
  assert.ok(code.includes('hashchange') && code.includes('part='));
});

test('inline script parses as JavaScript', () => {
  const codes = scriptsOf(build());
  assert.equal(codes.length, 1);
  assert.doesNotThrow(() => new Function(codes[0]));
});

test('dark kind colours can take effect: light rules come before the dark block', () => {
  const style = build().match(/<style>([\s\S]*?)<\/style>/)[1];
  const media = style.indexOf('prefers-color-scheme: dark');
  assert.ok(media > 0);
  for (const [sel, light, dark] of [['.k-entry rect', '#fde68a', '#78350f'], ['.sw-entry', '#fde68a', '#78350f']]) {
    const li = style.indexOf(`${sel}{${sel.includes('rect') ? 'fill' : 'background'}:${light}`);
    const di = style.indexOf(`${sel}{${sel.includes('rect') ? 'fill' : 'background'}:${dark}`);
    assert.ok(li >= 0 && li < media, sel + ' light');
    assert.ok(di > media, sel + ' dark');
  }
});

test('an address naming an inherited object member is ignored', () => {
  const code = scriptsOf(build())[0];
  assert.ok(code.includes('Object.create(null)'));
});

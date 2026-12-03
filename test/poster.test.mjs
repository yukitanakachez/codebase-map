import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { escapeHtml } from '../lib/escape.mjs';
import { textWidth, fitText, layoutMap } from '../lib/layout.mjs';
import { posterSvg } from '../lib/svg.mjs';
import { KINDS } from '../lib/kinds.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/checked-map.json', import.meta.url), 'utf8'));

function makeMap(nParts, nLinks, nameOf = (i) => `Part number ${i}`) {
  const parts = [];
  for (let i = 1; i <= nParts; i++) {
    parts.push({ id: `p${i}`, name: nameOf(i), kind: KINDS[i % KINDS.length].id, purpose: 'x', paths: [], fileCount: i });
  }
  const links = [];
  for (let k = 0; k < nLinks; k++) {
    const a = (k * 7) % nParts, b = (k * 3 + 1) % nParts;
    if (a === b) continue;
    links.push({ from: `p${a + 1}`, to: `p${b + 1}`, label: `calls ${k}`, evidencePath: 'a', evidenceQuote: 'b' });
  }
  return { ...fixture, parts, links };
}

const wide = (n) => makeMap(n, 0); // no links: every box sits in one rank
function makeCrossMap() {
  const map = makeMap(14, 0);
  const links = [];
  for (let k = 0; k < 30; k++) {
    const label = `link ${k} `.padEnd(40, 'w');
    links.push({ from: `p${(k % 7) + 1}`, to: `p${8 + ((k * 3 + Math.floor(k / 7)) % 7)}`, label, evidencePath: 'a', evidenceQuote: 'b' });
  }
  return { ...map, links };
}

function makeFanMap() {
  const map = makeMap(14, 0);
  const links = [];
  for (let i = 2; i <= 14; i++) links.push({ from: 'p1', to: `p${i}`, label: `reads part ${i}`, evidencePath: 'a', evidenceQuote: 'b' });
  return { ...map, links };
}

const cases = {
  fan: makeFanMap(),
  wideLabels: makeCrossMap(),
  fixture,
  four: makeMap(4, 5),
  fourteen: makeMap(14, 30),
  fourteenFlat: wide(14),
  fourteenLong: makeMap(14, 30, (i) => 'A very long part name number ' + i + ' that goes on and on'),
};

test('escapeHtml escapes and drops illegal characters', () => {
  assert.equal(escapeHtml(`& < > " '`), '&amp; &lt; &gt; &quot; &#39;');
  assert.equal(escapeHtml('a\u0000b\u0007c\td\ne'), 'abc\td\ne');
  assert.equal(escapeHtml(undefined), '');
});

test('textWidth and fitText', () => {
  assert.ok(textWidth('abc', 14) > 0);
  assert.ok(textWidth('abcdef', 14) > textWidth('abc', 14));
  assert.equal(textWidth('abc', 28), textWidth('abc', 14) * 2);
  assert.equal(fitText('short', 500, 14), 'short');
  const cut = fitText('x'.repeat(60), 150, 14);
  assert.ok(cut.endsWith('…'));
  assert.ok(textWidth(cut, 14) <= 150);
});

for (const [name, map] of Object.entries(cases)) {
  test(`layout holds for ${name}`, () => {
    const l = layoutMap(map);
    assert.ok(l.width >= 1200 && l.width <= 2400, `width ${l.width}`);
    assert.equal(l.boxes.length, map.parts.length);
    for (const b of l.boxes) {
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.w <= l.width && b.y + b.h <= l.height, `${b.id} inside`);
    }
    for (let i = 0; i < l.boxes.length; i++) {
      for (let j = i + 1; j < l.boxes.length; j++) {
        const a = l.boxes[i], b = l.boxes[j];
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        assert.ok(apart, `${a.id} and ${b.id} overlap`);
      }
    }
    assert.deepEqual(layoutMap(map), l);
    for (const a of l.arrows) {
      assert.ok(a.points.length >= 2);
      assert.ok(Number.isFinite(a.labelX) && a.labelX >= 0 && a.labelX <= l.width, 'labelX inside');
      assert.ok(Number.isFinite(a.labelY) && a.labelY >= 0 && a.labelY <= l.height, 'labelY inside');
      for (const p of a.points) {
        assert.ok(Number.isFinite(p.x) && p.x >= 0 && p.x <= l.width, `point x ${p.x} inside`);
        assert.ok(Number.isFinite(p.y) && p.y >= 0 && p.y <= l.height, `point y ${p.y} inside`);
      }
    }
  });
}

test('box texts', () => {
  const l = layoutMap(cases.fixture);
  assert.match(l.boxes[0].sub, /^\d+ files?$/);
  assert.equal(layoutMap(makeMap(1, 0)).boxes[0].sub, '1 file');
  const long = layoutMap(makeMap(3, 2, () => 'N'.repeat(60)));
  assert.ok(long.boxes.every((b) => b.label.endsWith('…')));
});

// A small tag-balance parser: every tag closes, attributes are quoted, no raw < or & in text.
function checkXml(s) {
  const stack = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === '<') {
      const end = s.indexOf('>', i);
      assert.ok(end > 0, 'unterminated tag');
      const tag = s.slice(i + 1, end);
      assert.ok(!tag.includes('<'), 'raw < in tag');
      if (tag.startsWith('/')) {
        assert.equal(stack.pop(), tag.slice(1).trim(), 'mismatched close');
      } else {
        const m = /^([A-Za-z][\w:-]*)((?:\s+[\w:-]+="[^"<]*")*)\s*(\/?)$/.exec(tag);
        assert.ok(m, `bad tag <${tag.slice(0, 60)}>`);
        const amp = m[2].replace(/&(amp|lt|gt|quot|#39);/g, '');
        assert.ok(!amp.includes('&'), 'raw & in attribute');
        if (!m[3]) stack.push(m[1]);
      }
      i = end + 1;
    } else {
      const next = s.indexOf('<', i);
      const text = s.slice(i, next < 0 ? s.length : next);
      assert.ok(!text.replace(/&(amp|lt|gt|quot|#39);/g, '').includes('&'), 'raw & in text');
      assert.ok(!text.includes('>'), 'raw > in text');
      i = next < 0 ? s.length : next;
    }
  }
  assert.deepEqual(stack, [], 'unclosed tags');
}

for (const [name, map] of Object.entries(cases)) {
  test(`svg for ${name}`, () => {
    const l = layoutMap(map);
    const svg = posterSvg(map, l);
    assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
    assert.match(svg, new RegExp(`<svg[^>]* width="${l.width}"`));
    checkXml(svg);
    const ids = [...svg.matchAll(/data-part="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(ids, map.parts.map((p) => p.id));
    assert.ok(svg.includes(escapeHtml(map.repo.fullName)));
    assert.ok(svg.includes(map.commit.short));
    assert.ok(svg.includes('marker'));
    assert.ok(!/<script|href|url\((?!#)|<foreignObject|@font-face/i.test(svg));
    assert.deepEqual([...svg.matchAll(/https?:[^"\s<]*/g)].map((m) => m[0]), ['http://www.w3.org/2000/svg']);
  });
}

test('arrow labels are spread out when labels get no room', () => {
  const l = layoutMap(cases.fan);
  assert.equal(l.arrows.length, 13);
  const svg = posterSvg(cases.fan, l);
  const spots = new Set([...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)" font-size="11" text-anchor="middle" fill="#374151">reads/g)].map((m) => `${m[1]},${m[2]}`));
  assert.ok(spots.size > 1, 'labels are not all at one spot');
  assert.equal(spots.size, 13);
});

test('hostile text appears only escaped', () => {
  const map = makeMap(3, 2);
  map.parts[0].name = '<script>alert(1)</script> & "x"';
  map.summary = 'ends with ]]> and <b>bold</b>';
  const svg = posterSvg(map, layoutMap(map));
  checkXml(svg);
  assert.ok(!svg.includes('<script'));
  assert.ok(!svg.includes(']]>'));
  assert.ok(!svg.includes('<b>'));
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes(']]&gt;'));
});

test('legend lists only used kinds', () => {
  const svg = posterSvg(fixture, layoutMap(fixture));
  const used = new Set(fixture.parts.map((p) => p.kind));
  for (const k of KINDS) assert.equal(svg.includes(`>${k.label}<`), used.has(k.id), k.id);
});

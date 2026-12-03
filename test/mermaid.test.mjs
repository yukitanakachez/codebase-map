import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileLink, commitLink, partLink } from '../lib/links.mjs';
import { mermaidDiagram, checkMermaidLines, readmeSnippet, mermaidLabel, MERMAID_LINES } from '../lib/mermaid.mjs';
import { KINDS } from '../lib/kinds.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/checked-map.json', import.meta.url), 'utf8'));
const SHA = fixture.commit.sha;

function bigMap(n = 9, names = null) {
  const parts = [];
  for (let i = 1; i <= n; i++) {
    parts.push({
      id: `p${i}`, name: names ? names[i % names.length] : `Part ${i}`, kind: KINDS[i % KINDS.length].id,
      purpose: `Purpose ${i}`, paths: [{ path: `src/d${i}`, type: 'dir', read: false }], fileCount: i,
    });
  }
  const links = [];
  for (let i = 1; i < n; i++) links.push({ from: `p${i}`, to: `p${i + 1}`, label: i % 2 ? 'calls' : '', evidencePath: 'a', evidenceQuote: 'b' });
  return { ...fixture, parts, links };
}

test('fixture and 9-part map pass the grammar', () => {
  for (const map of [fixture, bigMap()]) {
    const text = mermaidDiagram(map);
    const r = checkMermaidLines(text);
    assert.equal(r.ok, true, r.badLine);
    assert.equal(r.nodes, map.parts.length);
    assert.equal(text.split('\n')[0], 'flowchart TD');
  }
});

test('subgraphs only at 8 parts or more', () => {
  assert.ok(!/subgraph/.test(mermaidDiagram(bigMap(7))));
  assert.ok(/subgraph k\d+\["/.test(mermaidDiagram(bigMap(8))));
  assert.ok(!/subgraph/.test(mermaidDiagram(fixture)));
  const t = mermaidDiagram(bigMap(9));
  assert.equal((t.match(/^subgraph /gm) || []).length, (t.match(/^end$/gm) || []).length);
});

test('hostile names cannot add or break a line', () => {
  const names = ['a"b', 'x]', '[y', 'p|q', 'z --> p2', 'two\nlines\r\nmore', 'end', '#quot;', 'back`tick`', '</script>', 'ctl\u0000\u001b\u2028x', '%%{init}%%', 'a;b'];
  for (const n of [9, 5]) {
    const map = bigMap(n, names);
    map.links = map.links.map((l, i) => ({ ...l, label: names[i % names.length] }));
    const text = mermaidDiagram(map);
    const lines = text.split('\n');
    const expected = 1 + n + map.links.length + n + (n >= 8 ? 2 * new Set(map.parts.map((p) => p.kind)).size : 0);
    assert.equal(lines.length, expected);
    const r = checkMermaidLines(text);
    assert.equal(r.ok, true, r.badLine);
    assert.equal(r.nodes, n);
    const start = /^(flowchart TD|p\d+\[|p\d+ -->|subgraph k\d+\[|end$|click p\d+ href )/;
    for (const line of lines) {
      assert.ok(start.test(line), line);
      for (const m of line.matchAll(/\["([^\n]*?)"\]|\|"([^\n]*?)"\|/g)) {
        const inner = m[1] ?? m[2];
        assert.ok(!/["\[\]|<>`]/.test(inner.replace(/#quot;/g, '')), inner);
        assert.ok(!/#(?!quot;|\d+;)/.test(inner), inner);
      }
    }
  }
});

test('mermaidLabel neutralises entities and quotes', () => {
  const l = mermaidLabel('#quot; `y` </script>\n');
  assert.ok(!/["`<>\n]/.test(l));
  assert.ok(!/#quot;/.test(l));
  assert.equal(mermaidLabel('#quot;'), '#35;quot#59;');
  assert.equal(mermaidLabel('say "hi"'), 'say #quot;hi#quot;');
});

test('checkMermaidLines rejects foreign lines', () => {
  assert.equal(checkMermaidLines('flowchart TD\np1["a"]\nclassDef x fill:red').ok, false);
  assert.equal(checkMermaidLines('flowchart TD\np1["a"]\nclassDef x fill:red').badLine, 'classDef x fill:red');
  assert.equal(checkMermaidLines('graph LR').ok, false);
  assert.equal(checkMermaidLines('flowchart TD\np1["a"] --> p2').ok, false);
  assert.ok(Array.isArray(Object.values(MERMAID_LINES)));
});

test('click links hold the full sha', () => {
  const text = mermaidDiagram(bigMap());
  const clicks = text.split('\n').filter((l) => l.startsWith('click '));
  assert.equal(clicks.length, 9);
  for (const c of clicks) assert.ok(c.includes(`/${SHA}/`) && SHA.length === 40);
});

test('links', () => {
  assert.equal(fileLink(fixture, 'a b/c#d.js'), `https://github.com/acme/tiny-shop/blob/${SHA}/a%20b/c%23d.js`);
  assert.equal(fileLink(fixture, 'src/routes', 'dir'), `https://github.com/acme/tiny-shop/tree/${SHA}/src/routes`);
  assert.equal(commitLink(fixture), `https://github.com/acme/tiny-shop/commit/${SHA}`);
  assert.equal(partLink(fixture, fixture.parts[1]), fileLink(fixture, 'src/routes', 'dir'));
  assert.ok(!/api\.github|token/i.test(partLink(fixture, fixture.parts[0])));
});

test('readme snippet', () => {
  const map = bigMap(9, ['a|b', 'c\nd', '`x`', '```', 'plain']);
  map.parts.forEach((p, i) => { p.purpose = i % 2 ? 'has | pipe\nand break ```' : 'ok `code`'; });
  const md = readmeSnippet(map);
  const lines = md.split('\n');
  assert.equal(lines.filter((l) => l.startsWith('```')).length, 2);
  assert.equal(lines.filter((l) => l === '```mermaid').length, 1);
  assert.equal(lines.filter((l) => /^\| \[/.test(l)).length, 9);
  for (const l of lines.filter((l) => /^\| \[/.test(l))) assert.equal(l.replace(/\\\|/g, '').split('|').length, 5);
  assert.ok(md.includes(commitLink(map)));
  assert.ok(!md.includes('\r'));
  const fx = readmeSnippet(fixture);
  assert.equal(fx.split('\n').filter((l) => /^\| \[/.test(l)).length, fixture.parts.length);
});

test('names with only control characters fall back to the id', () => {
  const map = bigMap(3, ['\u0001', '\u007f', 'ok']);
  const text = mermaidDiagram(map);
  assert.ok(text.includes('p1["p1"]') || text.includes('p3["p3"]'));
  assert.equal(checkMermaidLines(text).ok, true);
  assert.equal(checkMermaidLines('flowchart TD\np1[""]').ok, false);
  assert.equal(checkMermaidLines('flowchart TD\np1["a"]\np2["b"]\np1 -->|""| p2').ok, false);
  const one = { ...fixture, parts: [{ ...fixture.parts[0], name: '\u0001' }], links: [] };
  assert.ok(mermaidDiagram(one).includes('p1["p1"]'));
  assert.ok(readmeSnippet(one).includes('| [p1](https://'));
});

test('parentheses in paths cannot end the markdown link', () => {
  const map = { ...fixture, parts: [{ ...fixture.parts[0], paths: [{ path: 'docs/a)b (1).md', type: 'file', read: true }] }], links: [] };
  assert.equal(fileLink(map, 'docs/a)b (1).md'), `https://github.com/acme/tiny-shop/blob/${SHA}/docs/a%29b%20%281%29.md`);
  const row = readmeSnippet(map).split('\n').find((l) => l.startsWith('| ['));
  const dest = row.match(/\]\((https:\/\/github\.com\/[^\s]*)\)/)[1];
  assert.ok(!/[()]/.test(dest.slice('https://github.com/'.length)));
  assert.ok(dest.endsWith('docs/a%29b%20%281%29.md'));
});

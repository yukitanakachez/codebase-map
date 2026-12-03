// Step 7b of DESIGN.md: architecture.mmd and the README block. Nothing from the model is written raw.
import { KINDS } from './kinds.mjs';
import { partLink, commitLink } from './links.mjs';

const SUBGRAPH_FROM = 8;

// The one place that makes a text safe inside a quoted Mermaid label. Mermaid reads #name; and #NNN; as
// entities inside quotes, so every character that matters becomes a decimal entity, and " becomes #quot;.
const ENTITY = { '"': '#quot;' };
const UNSAFE = /[#&<>"`\[\]{}()|;\\%:]/g;
export function mermaidLabel(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(UNSAFE, (c) => ENTITY[c] ?? `#${c.charCodeAt(0)};`);
}

export const MERMAID_LINES = {
  header: /^flowchart TD$/,
  node: /^p\d+\["[^"\r\n]+"\]$/,
  subgraph: /^subgraph k\d+\["[^"\r\n]+"\]$/,
  end: /^end$/,
  edge: /^p\d+ -->(?:\|"[^"\r\n]+"\|)? p\d+$/,
  click: /^click p\d+ href "https:\/\/github\.com\/[^"\s]*"$/,
};

export function checkMermaidLines(text) {
  const lines = String(text).split('\n');
  let nodes = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const ok = i === 0 ? MERMAID_LINES.header.test(line)
      : Object.entries(MERMAID_LINES).some(([k, re]) => k !== 'header' && re.test(line));
    if (!ok) return { ok: false, nodes, badLine: line };
    if (i > 0 && MERMAID_LINES.node.test(line)) nodes++;
  }
  return { ok: true, nodes, badLine: null };
}

export function mermaidDiagram(map) {
  const out = ['flowchart TD'];
  const node = (p) => `${p.id}["${mermaidLabel(p.name) || p.id}"]`;
  if (map.parts.length >= SUBGRAPH_FROM) {
    KINDS.forEach((k, i) => {
      const members = map.parts.filter((p) => p.kind === k.id);
      if (!members.length) return;
      out.push(`subgraph k${i + 1}["${mermaidLabel(k.label)}"]`, ...members.map(node), 'end');
    });
  } else {
    out.push(...map.parts.map(node));
  }
  const ids = new Set(map.parts.map((p) => p.id));
  for (const l of map.links ?? []) {
    if (!ids.has(l.from) || !ids.has(l.to)) continue;
    const label = mermaidLabel(l.label);
    out.push(label ? `${l.from} -->|"${label}"| ${l.to}` : `${l.from} --> ${l.to}`);
  }
  for (const p of map.parts) out.push(`click ${p.id} href "${partLink(map, p)}"`);
  return out.join('\n');
}

// Text for a markdown table cell or link text: one line, no pipe, no backtick, no raw HTML.
function cell(text) {
  return String(text ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`|<>&\[\]*_~]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function readmeSnippet(map) {
  const kindLabel = (id) => KINDS.find((k) => k.id === id)?.label ?? id;
  const rows = map.parts.map((p) => `| [${cell(p.name) || p.id}](${partLink(map, p)}) | ${cell(kindLabel(p.kind))} | ${cell(p.purpose)} |`);
  return [
    '## Architecture',
    '',
    '```mermaid',
    mermaidDiagram(map),
    '```',
    '',
    '| Part | Kind | Purpose |',
    '| --- | --- | --- |',
    ...rows,
    '',
    `Map of commit [${map.commit.short}](${commitLink(map)}) of ${cell(map.repo.fullName)}.`,
    '',
  ].join('\n');
}

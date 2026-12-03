// The nine kinds of part in a map. Light fills take dark text; dark fills take light text.
export const KINDS = [
  { id: 'entry', label: 'Entry point', fill: '#fde68a', stroke: '#b45309', darkFill: '#78350f', darkStroke: '#fbbf24' },
  { id: 'core', label: 'Core logic', fill: '#bfdbfe', stroke: '#1d4ed8', darkFill: '#1e3a8a', darkStroke: '#60a5fa' },
  { id: 'feature', label: 'Feature', fill: '#bbf7d0', stroke: '#15803d', darkFill: '#14532d', darkStroke: '#4ade80' },
  { id: 'interface', label: 'Interface', fill: '#fbcfe8', stroke: '#be185d', darkFill: '#831843', darkStroke: '#f472b6' },
  { id: 'data', label: 'Data', fill: '#ddd6fe', stroke: '#6d28d9', darkFill: '#4c1d95', darkStroke: '#a78bfa' },
  { id: 'tooling', label: 'Tooling', fill: '#fed7aa', stroke: '#c2410c', darkFill: '#7c2d12', darkStroke: '#fb923c' },
  { id: 'tests', label: 'Tests', fill: '#a5f3fc', stroke: '#0e7490', darkFill: '#164e63', darkStroke: '#22d3ee' },
  { id: 'docs', label: 'Docs', fill: '#e5e7eb', stroke: '#4b5563', darkFill: '#374151', darkStroke: '#9ca3af' },
  { id: 'config', label: 'Config', fill: '#fecaca', stroke: '#b91c1c', darkFill: '#7f1d1d', darkStroke: '#f87171' },
];

const IDS = new Set(KINDS.map((k) => k.id));
export function isKind(value) {
  return typeof value === 'string' && IDS.has(value);
}

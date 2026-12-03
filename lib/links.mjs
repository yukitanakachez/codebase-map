// Plain github.com links for a checked map. Never the API, never a token.
const enc = (p) => String(p).split('/').map((s) => encodeURIComponent(s).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/');
const base = (map) => `https://github.com/${map.repo.fullName}`;

export function fileLink(map, path, type = 'file') {
  return `${base(map)}/${type === 'dir' ? 'tree' : 'blob'}/${map.commit.sha}/${enc(path)}`;
}
export function commitLink(map) {
  return `${base(map)}/commit/${map.commit.sha}`;
}
export function partLink(map, part) {
  const first = part.paths[0];
  return fileLink(map, first.path, first.type);
}

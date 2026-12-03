// Pure checks on a repo path (forward slashes).
export const MANIFEST_NAMES = [
  'package.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'Cargo.toml', 'go.mod',
  'pom.xml', 'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'mix.exs', 'pubspec.yaml',
  'Package.swift', 'CMakeLists.txt', 'Makefile', 'deno.json',
];

const CODE_EXT = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'py', 'go', 'rs', 'java', 'kt', 'kts', 'rb', 'php',
  'c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'cs', 'swift', 'scala', 'sh', 'bash', 'zsh', 'lua', 'ex', 'exs',
  'dart', 'vue', 'svelte', 'm', 'mm', 'r', 'pl', 'hs', 'clj', 'erl', 'groovy', 'zig', 'jl',
]);
const TEXT_EXT = new Set([
  'md', 'txt', 'rst', 'json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'xml', 'html', 'css', 'scss', 'sql', 'gradle', 'mdx',
]);
const TEXT_NAMES = new Set(['Makefile', 'Dockerfile', ...MANIFEST_NAMES]);
const LOCK_NAMES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'Cargo.lock', 'poetry.lock',
  'Gemfile.lock', 'composer.lock', 'go.sum', 'Pipfile.lock', 'uv.lock', 'bun.lock', 'mix.lock', 'pubspec.lock',
]);

export function baseName(path) {
  return String(path).split('/').pop();
}
function extOf(name) {
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase();
}
function isMinified(name) {
  return /\.min\.(js|css|mjs)$/i.test(name);
}

export function isCodeFile(path) {
  const name = baseName(path);
  return CODE_EXT.has(extOf(name)) && !isMinified(name);
}

export function isManifest(path) {
  return MANIFEST_NAMES.includes(baseName(path));
}

export function isTextFile(path) {
  const name = baseName(path);
  if (LOCK_NAMES.has(name) || /\.lock$/i.test(name) || isMinified(name)) return false;
  if (isCodeFile(path) || TEXT_NAMES.has(name)) return true;
  return TEXT_EXT.has(extOf(name));
}

export function isReadme(path) {
  return /^readme(\.[^.]+)?$/i.test(baseName(path));
}

export function depthOf(path) {
  return String(path).split('/').length - 1;
}

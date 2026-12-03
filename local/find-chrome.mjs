// Local only: where Chrome is on this machine. CHROME_PATH comes first; then an installed Google Chrome; then the
// newest Chrome for Testing in puppeteer's cache ($PUPPETEER_CACHE_DIR, else ~/.cache/puppeteer), which survives
// Chrome being updated or removed. On an arm64 Mac a mac_arm build beats a mac (x64) one, which would run under
// Rosetta; on x64, arm builds are skipped. No dependencies: other programs import this file by its path.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const MAC_APP = join('Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome');
const INSTALLED = {
  darwin: (home) => [join('/', MAC_APP), join(home, MAC_APP)],
  linux: () => ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'],
};

const macBinary = (arch) => join(`chrome-mac-${arch}`, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
// For each platform: the cache's folder prefixes, best first, with where the binary sits inside such a folder.
const CACHED = {
  darwin: (arch) => (arch === 'arm64' ? { mac_arm: macBinary('arm64'), mac: macBinary('x64') } : { mac: macBinary('x64') }),
  linux: () => ({ linux: join('chrome-linux64', 'chrome') }),
};
const BUILD = /^([a-z_]+)-(\d+(?:\.\d+)*)$/;

const newerFirst = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (y[i] ?? 0) - (x[i] ?? 0);
  return 0;
};

const foldersIn = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The path of a Chrome that is there, or null. Every place it looks can be given, so a test can fake a machine. */
export function findChrome({ env = process.env, home = homedir(), platform = process.platform, arch = process.arch, exists = existsSync } = {}) {
  const installed = [env.CHROME_PATH, ...(INSTALLED[platform]?.(home) ?? [])].find((p) => p && exists(p));
  if (installed) return installed;

  const cache = join(env.PUPPETEER_CACHE_DIR || join(home, '.cache', 'puppeteer'), 'chrome');
  const builds = foldersIn(cache).map((dir) => BUILD.exec(dir)).filter(Boolean);
  for (const [prefix, binary] of Object.entries(CACHED[platform]?.(arch) ?? {})) {
    for (const [dir] of builds.filter((b) => b[1] === prefix).sort((a, b) => newerFirst(a[2], b[2]))) {
      const p = join(cache, dir, binary);
      if (exists(p)) return p;
    }
  }
  return null;
}

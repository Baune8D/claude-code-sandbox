// The version of this copy, and the newest release GitHub has, for `claude-sandbox update`, for the
// notice the session hook gives, and for sandbox.minimumVersion.
//
//     node version.ts --check    look the newest release up and record it
//
// An installed copy looks at most once a day, in a process of its own that no session waits for, and
// records the answer in the helpers' folder, which no sandboxed command may write.
// CC_SANDBOX_NO_UPDATE_CHECK=1 turns that off.

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALLED, testing } from './install.ts';

const SELF = fileURLToPath(import.meta.url);
const LATEST = 'https://api.github.com/repos/Baune8D/claude-code-sandbox/releases/latest';
const DAY_MS = 24 * 60 * 60 * 1000;

export const VERSION = (JSON.parse(readFileSync(join(dirname(SELF), '..', 'package.json'), 'utf8')) as { version: string }).version;

const PLAIN = /^v?(\d+)\.(\d+)\.(\d+)$/;

export const isVersion = (value: unknown): value is string => typeof value === 'string' && PLAIN.test(value);

// Below zero when a is older than b, zero when they are the same, above when it is newer.
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => (PLAIN.exec(v) ?? []).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) {
    const by = (x[i] ?? 0) - (y[i] ?? 0);
    if (by !== 0) return by;
  }
  return 0;
}

// The newest release's version, without the v of its tag, or null when GitHub gives none.
export function newestRelease(curl: string): string | null {
  const run = spawnSync(curl, ['-q', '-fsSL', '--proto', '=https', '--max-time', '10', LATEST], { encoding: 'utf8', timeout: 15_000 });
  try {
    const tag = run.status === 0 ? (JSON.parse(run.stdout) as { tag_name?: unknown }).tag_name : null;
    return isVersion(tag) ? tag.replace(/^v/, '') : null;
  } catch {
    return null;
  }
}

const recordFile = (): string => testing('CC_SANDBOX_UPDATE_FILE') ?? join(homedir(), '.cache', 'claude-sandbox', 'newest-release.json');

function record(): { checked: number; version: string | null } {
  try {
    const { checked, version } = JSON.parse(readFileSync(recordFile(), 'utf8')) as { checked?: unknown; version?: unknown };
    return { checked: typeof checked === 'number' ? checked : 0, version: isVersion(version) ? version : null };
  } catch {
    return { checked: 0, version: null };
  }
}

// The newest release when it is newer than this copy, as last recorded, or null. When the record is a
// day old, a process of its own looks again, for the next session. A checkout is not updated by a
// release, so it looks only when the suites name a record of their own.
export function newerRelease(): string | null {
  if ((!INSTALLED && testing('CC_SANDBOX_UPDATE_FILE') === undefined) || process.env.CC_SANDBOX_NO_UPDATE_CHECK) return null;
  const { checked, version } = record();
  if (Math.abs(Date.now() - checked) > DAY_MS) {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SELF, '--check'], { detached: true, stdio: 'ignore' });
    // Without a check there is no notice, which is no reason for a session to fail.
    child.on('error', () => undefined);
    child.unref();
  }
  return version !== null && compareVersions(version, VERSION) > 0 ? version : null;
}

if (process.argv[1] === SELF && process.argv[2] === '--check') {
  const file = recordFile();
  // An answer that did not come keeps the version last seen, and waits a day like any other.
  const version = newestRelease(testing('CC_SANDBOX_INSTALL_CURL') ?? '/usr/bin/curl') ?? record().version;
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(`${file}.${process.pid}`, `${JSON.stringify({ checked: Date.now(), version })}\n`);
  renameSync(`${file}.${process.pid}`, file);
}

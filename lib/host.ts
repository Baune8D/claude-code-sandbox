// What the helper and the file check read from the Mac: the sandbox's policy, the developer's own
// settings, the repository a folder is in, and paths as Seatbelt matches them.

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type GitRepository, type SandboxSettings, configDirOf, configDirProblem, forConfigDir, policyProblem, withDeveloperSettings } from './policy.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
export const INSTALLED = existsSync(join(ROOT, 'INSTALLED'));
// The policy comes with the sandbox, and a policy.json in the user's own folder replaces it whole,
// for a user who wants to close something the shipped one opens; the developer's Claude Code
// settings can only add to it. CC_SANDBOX_POLICY is for the test suites, and an installed copy ignores it, since a
// repository's settings could set it too.
const SHIPPED_POLICY = join(ROOT, 'policy', 'settings.json');
export const CONFIG_FOLDER = join(homedir(), '.config', 'claude-code-sandbox');

export function policyFile(): string {
  if (!INSTALLED && process.env.CC_SANDBOX_POLICY) return process.env.CC_SANDBOX_POLICY;
  const own = join(CONFIG_FOLDER, 'policy.json');
  return existsSync(own) ? own : SHIPPED_POLICY;
}

// What no sandboxed command and none of Claude's file tools may write, whatever the policy opens:
// the user's policy folder and the installed copy, whose policy and code decide what the sandbox
// allows. A checkout is left writable, so that the suites can run from one.
export const protectedPaths = (): string[] => [CONFIG_FOLDER, ...(INSTALLED ? [ROOT] : [])];

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The Claude Code configuration folder of this process's session: CLAUDE_CONFIG_DIR, or ~/.claude.
// The helper serves one folder, the one of the call that started it, and checks each call's against
// it; the file check and the session hook run in the session's own environment.
export const configDir = (): string => configDirOf(process.env.CLAUDE_CONFIG_DIR, homedir());

// The developer's own Claude Code settings, in the session's configuration folder, whose sandbox
// lists add to the policy's, and whose excludedCommands the helper honours.
// CC_SANDBOX_USER_SETTINGS is for the test suites, which run with the developer's own home folder;
// an installed copy ignores it, as it does CC_SANDBOX_POLICY.
export const userSettingsFile = (dir: string): string => (!INSTALLED && process.env.CC_SANDBOX_USER_SETTINGS) || join(dir, 'settings.json');

// How the helper and the file check match the policy's paths on this Mac, for configDirProblem.
const MAC_CHECK = () => ({ home: homedir(), resolve: resolvedWithCase, resolveDeny: resolvedDenyWithCase, resolveTarget: resolvedTargetWithCase });

// The policy as its file has it, without the developer's settings.
export function readBasePolicy(): SandboxSettings {
  const file = policyFile();
  let policy: unknown;
  try {
    policy = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`could not read the sandbox policy in ${file}: ${message(e)}`, { cause: e });
  }
  const problem = policyProblem(policy);
  if (problem) throw new Error(`the sandbox policy in ${file} cannot be used: ${problem}`);
  return policy as SandboxSettings;
}

// The policy, with the developer's own entries from the configuration folder's settings added. A
// folder the sandbox must not take settings from throws, with the reason. A developer file that is
// missing or cannot be parsed adds nothing, and refuses nothing either.
export function readPolicy(dir: string): SandboxSettings {
  const policy = readBasePolicy();
  const problem = configDirProblem(policy, dir, MAC_CHECK());
  if (problem) throw new Error(problem);
  let developer: unknown = null;
  try {
    developer = JSON.parse(readFileSync(userSettingsFile(dir), 'utf8'));
  } catch {
    // No settings of the developer's own.
  }
  return withDeveloperSettings(forConfigDir(policy, dir, homedir()), developer, homedir(), dir);
}

// What a configuration folder other than ~/.claude links into ~/.claude, which the sandbox closes
// under another folder: the real paths that the links directly in the folder, and in its skills
// folder, lead to, where they lie inside ~/.claude; a link to all of it opens nothing. An account set up to share CLAUDE.md, agents and
// skills with the default one links them so, and keeps them readable that way. A link elsewhere opens
// nothing; the policy decides there. Neither sandboxed commands nor Claude's tools can make a link
// in the folder.
export function linkedIntoDefault(dir: string): string[] {
  const defaultDir = join(homedir(), '.claude');
  if (dir === defaultDir) return [];
  const within = [defaultDir, real(defaultDir)];
  const found = new Set<string>();
  for (const folder of [dir, join(dir, 'skills')]) {
    let names: string[];
    try {
      names = readdirSync(folder);
    } catch {
      continue;
    }
    for (const name of names) {
      const path = join(folder, name);
      try {
        if (!lstatSync(path).isSymbolicLink()) continue;
        const target = realpathSync(path);
        if (within.some(root => target.startsWith(`${root}/`))) found.add(target);
      } catch {
        // A link that leads nowhere opens nothing.
      }
    }
  }
  return [...found];
}

// A link resolved where the path exists, and the path as given where it does not.
export function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

// As real, with the folders' own letter case as well, on a disk that ignores case, as a Mac's does
// by default.
function realWithCase(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

// A policy entry with the links in its nearest existing folder resolved, as Seatbelt matches it:
// /var is /private/var, also for a file that does not exist yet. A glob keeps its pattern after
// the part that names folders.
export const resolved = (p: string): string => resolvedWith(p, real);

// As resolved, with the folders' own letter case as well.
export const resolvedWithCase = (p: string): string => resolvedWith(p, realWithCase);

// A deny with the links in it resolved all the way, with the folders' own letter case, as
// sandbox-runtime resolves a deny: a link to a folder above it widens the deny to that folder. One
// that would land on / or in /dev stays as written, as there.
export const resolvedDenyWithCase = (p: string): string => resolvedWith(p, realWithCase, true);

function resolvedWith(p: string, realOf: (p: string) => string, deny = false): string {
  const parts = p.split('/');
  const fixed = parts.findIndex(part => /[*?[]/.test(part));
  const head = fixed === -1 ? p : parts.slice(0, fixed).join('/') || '/';
  const tail = fixed === -1 ? '' : parts.slice(fixed).join('/');
  let dir = head;
  let rest = '';
  while (dir !== '/' && dir !== '.' && realOf(dir) === dir && !existsSync(dir)) {
    rest = `/${basename(dir)}${rest}`;
    dir = dirname(dir);
  }
  const base = `${realOf(dir)}${rest}`;
  const out = tail ? `${base.replace(/\/$/, '')}/${tail}` : base;
  if (out === '/' || out === '/dev' || out.startsWith('/dev/')) return p;
  // A link that resolves to a folder above an allow, or one of the helper's own rules, would widen
  // it to that folder and every sibling, so it stays as written. A deny follows it.
  return !deny && p.startsWith(`${out}/`) ? p : out;
}

// The path a tool names, where it really is, with the folders' own letter case. Unlike an entry it
// follows a link to a folder above it, since that folder is what the tool then reaches, and *, ? and
// [ in it are part of a name, as in Next.js's [id] folders, not a pattern. The nearest name that
// exists is resolved, a link included, and what does not exist yet is kept below it. A link that
// leads nowhere cannot be placed, so it throws, and the check refuses.
export function resolvedTargetWithCase(p: string): string {
  let dir = p;
  let rest = '';
  while (dir !== '/' && !named(dir)) {
    rest = `/${basename(dir)}${rest}`;
    dir = dirname(dir);
  }
  let found: string;
  try {
    found = realpathSync.native(dir);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? 'an error';
    throw new Error(`${dir} cannot be followed (${code}), as a link to a path that does not exist cannot, so where it leads cannot be checked`, { cause: e });
  }
  return found === '/' ? rest || '/' : `${found}${rest}`;
}

// Whether a name exists, a link that leads nowhere included, which existsSync reports as missing.
function named(p: string): boolean {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function gitRepository(cwd: string): GitRepository | null {
  // Bounded, since a stalled filesystem would otherwise hold up every session's calls.
  const r = spawnSync('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  // A git that does not answer is not a folder outside a repository: the call would lose its
  // worktree's common folder without a word. It is refused, with the reason.
  if (r.error) throw new Error(`git did not answer for ${cwd} within five seconds: ${r.error.message}`, { cause: r.error });
  const [toplevel, commonDir] = r.status === 0 ? r.stdout.split('\n') : [];
  return toplevel && commonDir ? { toplevel, commonDir } : null;
}

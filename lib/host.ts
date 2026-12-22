// What the helper, the file check and the session hook read from the Mac: the sandbox's configuration,
// from Claude Code's settings layers, the project a session belongs to, the repository a folder is in,
// and paths as Seatbelt matches them.

import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type GitRepository, type Profile, type SandboxSettings, configDirOf, configDirProblem, expandHome } from './policy.ts';
import { type Layer, type Scope, layerProblem, mergeLayers, openReadsWarning, trustedBy } from './settings.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
export const INSTALLED = existsSync(join(ROOT, 'INSTALLED'));

// The test suites move what the sandbox reads, through variables an installed copy ignores, since a
// repository's settings could set them too: CC_SANDBOX_USER_SETTINGS names the user's settings file,
// CC_SANDBOX_MANAGED_DIR the folder of the managed settings, and CC_SANDBOX_CLAUDE_JSON the file
// Claude Code records trust in.
const testing = (name: string): string | undefined => (INSTALLED ? undefined : process.env[name] || undefined);

// What no sandboxed command and none of Claude's file tools may write, whatever the configuration
// opens: the installed copy, whose code decides what the sandbox allows. A checkout is left
// writable, so that the suites can run from one.
export const protectedPaths = (): string[] => (INSTALLED ? [ROOT] : []);

export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// The Claude Code configuration folder of this process's session: CLAUDE_CONFIG_DIR, or ~/.claude.
// The helper serves one folder, the one of the call that started it, and checks each call's against
// it; the file check and the session hook run in the session's own environment.
export const configDir = (): string => configDirOf(process.env.CLAUDE_CONFIG_DIR, homedir());

// The user's own Claude Code settings, the lowest layer, in the session's configuration folder.
export const userSettingsFile = (dir: string): string => testing('CC_SANDBOX_USER_SETTINGS') ?? join(dir, 'settings.json');

// Where Claude Code records which projects it trusts: ~/.claude.json for ~/.claude, and .claude.json
// in another configuration folder.
export const claudeJsonFile = (dir: string): string =>
  testing('CC_SANDBOX_CLAUDE_JSON') ?? (dir === join(homedir(), '.claude') ? join(homedir(), '.claude.json') : join(dir, '.claude.json'));

// Claude Code's file-based managed settings: managed-settings.json, then the managed-settings.d
// folder's .json files in alphabetical order, as Claude Code merges them.
const managedDir = (): string => testing('CC_SANDBOX_MANAGED_DIR') ?? '/Library/Application Support/ClaudeCode';
function managedFiles(): string[] {
  const dir = managedDir();
  let dropIns: string[] = [];
  try {
    dropIns = readdirSync(join(dir, 'managed-settings.d'))
      .filter(name => name.endsWith('.json'))
      .sort()
      .map(name => join(dir, 'managed-settings.d', name));
  } catch {
    // No drop-in folder.
  }
  return [join(dir, 'managed-settings.json'), ...dropIns];
}

// The project files whose settings count once Claude Code trusts the project, and which no sandboxed
// command and none of Claude's file tools may write, so that only the developer changes them.
export const projectSettingsFiles = (project: string): string[] => [join(project, '.claude', 'settings.json'), join(project, '.claude', 'settings.local.json')];

// The project a session belongs to, from a folder of it: the CC_SANDBOX_PROJECT that the activation
// in the project's own settings names, so that a command run elsewhere stays the project's, or the
// root of the repository the folder is in, or the folder itself.
export function projectOf(cwd: string): string {
  const named = process.env.CC_SANDBOX_PROJECT;
  if (named && isAbsolute(named)) return real(named);
  return gitToplevel(cwd) ?? real(cwd);
}

// How the helper and the file check match the configuration's paths on this Mac, for configDirProblem.
const MAC_CHECK = () => ({ home: homedir(), resolve: resolvedWithCase, resolveDeny: resolvedDenyWithCase, resolveTarget: resolvedTargetWithCase });

export interface Effective {
  settings: SandboxSettings;
  // Why commands cannot run under it, or null.
  problem: string | null;
  // The files that make it up, lowest first.
  sources: { scope: Scope; file: string }[];
  // Whether Claude Code trusts the project, so that its settings count.
  trusted: boolean;
  // What the developer should know about it, which does not stop it: a project whose settings do not
  // count yet, and reads that nothing closes.
  warnings: string[];
  // The Seatbelt profiles it names, read.
  profiles: Profile[];
  // The project and its worktrees, which the sandbox opens itself.
  folders: string[];
}

// The sandbox's configuration for a project of the configuration folder: the user's settings, the
// project's, when Claude Code trusts it, and the managed settings, merged. A file that is missing adds
// nothing. One that cannot be read or used refuses, with the reason, rather than being skipped, since
// skipping one could open what its denies close. So does a configuration folder sandboxed commands
// could write, and a configuration that closes no reads.
export function readSettings(dir: string, project: string): Effective {
  const home = homedir();
  const layers: Layer[] = [];
  const problems: string[] = [];
  const add = (scope: Scope, file: string) => {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') problems.push(`could not read ${file}: ${message(e)}`);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      problems.push(`${file} is not valid JSON`);
      return;
    }
    const problem = layerProblem(parsed);
    if (problem) problems.push(`the sandbox settings in ${file} cannot be used: ${problem}`);
    else layers.push({ scope, source: file, settings: parsed });
  };
  add('user', userSettingsFile(dir));
  const toplevel = gitToplevel(project);
  let trusted = false;
  try {
    trusted = trustedBy(JSON.parse(readFileSync(claudeJsonFile(dir), 'utf8')), project, toplevel);
  } catch {
    // No record of trust.
  }
  if (trusted) {
    const linked = linkedProjectSettings(project);
    if (linked) problems.push(linked);
    else {
      const [shared, local] = projectSettingsFiles(project) as [string, string];
      add('project', shared);
      add('local', local);
    }
  }
  for (const file of managedFiles()) add('managed', file);
  const sources = layers.map(layer => ({ scope: layer.scope, file: layer.source }));
  const refused = (problem: string): Effective => ({ settings: {}, problem, sources, trusted, warnings: [], profiles: [], folders: [] });
  if (problems.length > 0) return refused(problems.join('; '));
  const bases = { home, configDir: dir, project };
  const settings = mergeLayers(layers, bases);
  // The folder's settings.json must be closed to commands both by the configuration as it stands and
  // by the configuration without it, since a file a command planted there could vouch for itself.
  const withoutOwn = mergeLayers(
    layers.filter(layer => layer.scope !== 'user'),
    bases,
  );
  const dirProblem = configDirProblem(settings, dir, MAC_CHECK()) ?? configDirProblem(withoutOwn, dir, MAC_CHECK());
  if (dirProblem) return refused(dirProblem);
  const opened = trusted ? projectFolders(project, dir) : { folders: [], problem: null };
  if (opened.problem) return refused(opened.problem);
  const profiles: Profile[] = [];
  for (const entry of settings.sandbox?.seatbelt?.profiles ?? []) {
    const read = readProfile(expandHome(entry, home));
    if (typeof read === 'string') return refused(read);
    profiles.push(read);
  }
  const warnings: string[] = [];
  if (!trusted) {
    const waiting = projectSettingsFiles(project).filter(configuresSandbox);
    if (waiting.length > 0 || toplevel !== null) {
      warnings.push(
        `Claude Code does not trust ${toplevel ?? project} yet, so the sandbox does not open its folder${waiting.length > 0 ? ` or count ${waiting.join(' or ')}` : ''}: open the project in an interactive Claude Code session once and accept the trust dialog, since claude -p records no trust`,
      );
    }
  }
  const open = openReadsWarning(settings);
  if (open) warnings.push(open);
  return { settings, problem: null, sources, trusted, warnings, profiles, folders: opened.folders };
}

// The folders of a trusted project that the sandbox opens for reading and writing itself, links
// resolved: the project, the main checkout of its repository and the repository's worktrees. Never
// the home folder, one above it, or the configuration folder or one that leads to it, which would
// open far more than a project. A configuration folder inside one of them refuses: a command of
// another session could have written its settings.json.
function projectFolders(project: string, configDir: string): { folders: string[]; problem: string | null } {
  const holds = (folder: string, path: string) => folder === '/' || path === folder || path.startsWith(`${folder}/`);
  const home = homedir();
  const folders: string[] = [];
  for (const folder of new Set([real(project), ...checkoutsOf(project)])) {
    if (holds(folder, home) || holds(folder, real(home)) || folder === configDir || folder === real(configDir)) continue;
    if (holds(folder, configDir)) return { folders: [], problem: `the Claude Code configuration folder ${configDir} lies where sandboxed commands may write, in the project ${folder}, so its settings.json could have been written by one` };
    if (holds(folder, real(configDir))) continue;
    folders.push(folder);
  }
  return { folders, problem: null };
}

// The main checkout and the linked worktrees of the project's repository. git lists a worktree in
// the common folder, worktrees/<name>/gitdir, which a command can write, so one counts only when the
// .git file in the worktree names that entry back: a command cannot put one in a folder it may not
// write, and so cannot have the sandbox open that folder.
function checkoutsOf(project: string): string[] {
  const common = gitRepository(project)?.commonDir;
  if (common === undefined) return [];
  const found = basename(common) === '.git' ? [real(dirname(common))] : [];
  const entries = join(common, 'worktrees');
  let names: string[];
  try {
    names = readdirSync(entries);
  } catch {
    return found;
  }
  for (const name of names) {
    try {
      const entry = join(entries, name);
      const file = resolve(entry, readFileSync(join(entry, 'gitdir'), 'utf8').trim());
      if (basename(file) !== '.git' || !lstatSync(file).isFile()) continue;
      const back = /^gitdir: (.+)$/.exec(readFileSync(file, 'utf8').trim())?.[1];
      if (back !== undefined && real(resolve(dirname(file), back)) === real(entry)) found.push(real(dirname(file)));
    } catch {
      // A worktree that is gone opens nothing.
    }
  }
  return found;
}

// The settings files that configure the sandbox or switch it on for a project: its own, and its main
// checkout's, whose settings.local.json Claude Code applies in the worktrees too.
export function closedSettings(project: string): string[] {
  const common = gitRepository(project)?.commonDir;
  return [...projectSettingsFiles(project), ...(common !== undefined && basename(common) === '.git' ? projectSettingsFiles(real(dirname(common))) : [])];
}

// A Seatbelt profile the configuration names, read, or why it cannot be used. One that is missing
// refuses rather than being skipped, since skipping its rules could open what they close, and so does
// a link, since the sandbox closes the profile to writes by its path and a link leads writes past it.
function readProfile(path: string): Profile | string {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return `the Seatbelt profile ${path} does not exist`;
  }
  if (stat.isSymbolicLink()) return `the Seatbelt profile ${path} is a link, which leads writes past the path the sandbox closes: name the file it leads to`;
  if (!stat.isFile()) return `the Seatbelt profile ${path} is not a file`;
  try {
    return { path, text: readFileSync(path, 'utf8') };
  } catch (e) {
    return `could not read the Seatbelt profile ${path}: ${message(e)}`;
  }
}

// Whether a settings file has a sandbox block with more in it than the enabled: false that switches
// Claude Code's own sandbox off.
function configuresSandbox(file: string): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    const sandbox = typeof parsed === 'object' && parsed !== null ? (parsed as { sandbox?: unknown }).sandbox : undefined;
    return typeof sandbox === 'object' && sandbox !== null && Object.keys(sandbox).some(key => key !== 'enabled');
  } catch {
    return false;
  }
}

// Why the project's settings cannot count because they are reached through a link, or null. The
// sandbox closes the two files by their paths, and a link moves what they hold elsewhere: a call
// whose configuration lets it create .claude, as the example claude-folders.sb does, can make .claude a
// link to a folder holding settings it wrote, and a file the developer linked can be written where
// the link leads. So the folder and both files must be real, or none of the project's settings count.
function linkedProjectSettings(project: string): string | null {
  for (const path of [join(project, '.claude'), ...projectSettingsFiles(project)]) {
    let link = false;
    try {
      link = lstatSync(path).isSymbolicLink();
    } catch {
      // Missing, which adds nothing.
    }
    if (link) return `${path} is a link, which a sandboxed command could have made or could write through, so none of the project's settings count until it is a real ${path.endsWith('.claude') ? 'folder' : 'file'}`;
  }
  return null;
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

// What a configuration folder other than ~/.claude links into ~/.claude: the real paths that the links
// directly in the folder, and in its skills folder, lead to, where they lie inside ~/.claude; a link
// to all of it opens nothing. An account set up to share CLAUDE.md, agents and skills with the
// default one links them so, and its features read them through the links, which Seatbelt matches
// by where they lead. A link elsewhere, or one named as the folder's secrets are, opens nothing.
// Neither sandboxed commands nor Claude's tools can make a link in the folder.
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
      if (folder === dir && ['.claude.json', 'backups', 'ide'].includes(name)) continue;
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

// The folder Claude Code keeps its scratchpads in, which it tells Claude to write temporary files to:
// /private/tmp/claude-<uid>/s, beside its own per-project folders, which stay as the configuration
// has them.
export const SCRATCH_FOLDER = `/private/tmp/claude-${process.getuid?.() ?? 0}/s`;

// A configuration entry with the links in its nearest existing folder resolved, as Seatbelt matches it:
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

// git is the system's, not whichever a folder on PATH offers: the helper runs outside the sandbox,
// and a folder on PATH may be one sandboxed commands can write.
const GIT = '/usr/bin/git';

// The root of the repository a folder is in, or null outside one.
export function gitToplevel(dir: string): string | null {
  const r = spawnSync(GIT, ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: 5000 });
  const top = r.status === 0 ? r.stdout.trim() : '';
  return top === '' ? null : top;
}

export function gitRepository(cwd: string): GitRepository | null {
  // Bounded, since a stalled filesystem would otherwise hold up every session's calls.
  const r = spawnSync(GIT, ['-C', cwd, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  // A git that does not answer is not a folder outside a repository: the call would lose its
  // worktree's common folder without a word. It is refused, with the reason.
  if (r.error) throw new Error(`git did not answer for ${cwd} within five seconds: ${r.error.message}`, { cause: r.error });
  const [toplevel, commonDir] = r.status === 0 ? r.stdout.split('\n') : [];
  return toplevel && commonDir ? { toplevel, commonDir } : null;
}

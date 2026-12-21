// Turning the sandbox's policy into a sandbox-runtime configuration, and the sandbox's own rules
// into Seatbelt text appended to the generated profile.

import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import { basename, dirname, join, normalize, resolve } from 'node:path';

// The parts of a Claude Code settings file the sandbox reads: the policy has the same shape, so its
// sandbox block could move into Claude Code's own settings.
export interface SandboxSettings {
  permissions?: {
    deny?: string[];
  };
  sandbox?: {
    allowAppleEvents?: boolean;
    enableWeakerNetworkIsolation?: boolean;
    excludedCommands?: string[];
    credentials?: SandboxRuntimeConfig['credentials'];
    filesystem?: {
      allowRead?: string[];
      allowWrite?: string[];
      denyRead?: string[];
      denyWrite?: string[];
    };
    network?: {
      allowedDomains?: string[];
      deniedDomains?: string[];
      allowUnixSockets?: string[];
      allowLocalBinding?: boolean;
      allowMachLookup?: string[];
      // This sandbox's own key, which Claude Code does not know: the ports on localhost closed to commands
      // and to sandbox-runtime's proxy alike. buildConfig and extraRules write it out.
      deniedLocalPorts?: number[];
    };
  };
}

// The repository a command runs in, from `git rev-parse --show-toplevel --git-common-dir`.
export interface GitRepository {
  toplevel: string;
  commonDir: string;
}

export interface BuiltConfig {
  config: SandboxRuntimeConfig;
  // The policy's write denies, home expanded, which extraRules states again after it opens paths,
  // so that what the policy closes stays closed.
  policyWriteDenies: string[];
  // Where extraRules opens again what sandbox-runtime closes of its own: the folder a call starts
  // in, when allowWrite opens it, and nothing otherwise.
  openRoots: string[];
  // The policy's deniedLocalPorts, which extraRules closes to the command's own connections.
  closedPorts: number[];
}

// Each spelling of loopback a request through sandbox-runtime's proxy can name: a deniedDomains
// entry matches the address as the request names it, once sandbox-runtime has put it in its short
// form, and a connection to 0.0.0.0 or [::] reaches a server listening on loopback.
export const LOOPBACK_SPELLINGS: readonly string[] = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]'];

// Paths sandbox-runtime keeps unwritable under the working directory that this sandbox opens again
// in every checkout, each a regex on the path below the checkout: IDE folders, .mcp.json and the
// commands and agents in .claude, which developers have their agents change, git's hooks,
// without which git init and git clone stop at copying git's sample hooks, and .gitmodules,
// without which a clone of a repository with submodules stops at checking it out. The rest of
// what sandbox-runtime closes stays closed, as in Claude Code's own sandbox: .gitconfig, which git
// does not read in a checkout of its own, and the shell and ripgrep startup files, and whatever a
// later version adds. git's .git/config is opened through sandbox-runtime's own allowGitConfig. What the
// policy closes stays closed.
export const OPENED_IN_CHECKOUTS: readonly string[] = [
  String.raw`/\.idea(/.*)?$`,
  String.raw`/\.vscode(/.*)?$`,
  String.raw`/\.claude/(commands|agents)(/.*)?$`,
  String.raw`/\.mcp\.json$`,
  String.raw`/\.git/hooks(/.*)?$`,
  String.raw`/\.gitmodules$`,
];

// sandbox-runtime denies file-write-create and file-write-unlink in rules of their own, and a
// later file-write* rule does not override those, so an override names all three operations.
export const WRITE_OPERATIONS = 'file-write* file-write-create file-write-unlink';

export const expandHome = (p: string, home: string): string => p.replace(/^~(?=\/|$)/, () => home);

// The paths a permission rule list names for one tool: `Read(~/.aws/**)` gives `~/.aws`, and
// `Edit(//**/x)`, which Claude Code reads from the filesystem root, gives `/**/x`.
export function ruleTargets(rules: readonly string[], tool: string): string[] {
  const prefix = `${tool}(`;
  return rules
    .filter(r => r.startsWith(prefix) && r.endsWith(')'))
    .map(r => r.slice(prefix.length, -1))
    .map(p => (p.startsWith('//') ? p.slice(1) : p))
    .map(p => p.replace(/\/\*\*$/, ''));
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(e => typeof e === 'string');

// Why the helper must not run with this policy, or null. A policy whose shape the helper does not
// recognise would otherwise give a sandbox without its read denies, since sandbox-runtime reads
// everything it is not told to deny.
export function policyProblem(policy: unknown): string | null {
  if (!isObject(policy) || !isObject(policy.sandbox)) return 'it has no sandbox settings';
  const { filesystem, network } = policy.sandbox;
  if (!isObject(filesystem) || !isStrings(filesystem.denyRead) || filesystem.denyRead.length === 0) {
    return 'it has no sandbox.filesystem.denyRead list';
  }
  if (!isObject(network) || !isStrings(network.allowedDomains)) return 'it has no sandbox.network.allowedDomains list';
  const isPort = (p: unknown) => Number.isInteger(p) && (p as number) >= 1 && (p as number) <= 65535;
  if (network.deniedLocalPorts !== undefined && !(Array.isArray(network.deniedLocalPorts) && network.deniedLocalPorts.every(isPort))) {
    return 'its sandbox.network.deniedLocalPorts is not a list of ports';
  }
  const { credentials } = policy.sandbox;
  if (credentials !== undefined) {
    if (!isObject(credentials)) return 'its sandbox.credentials is not an object';
    const { envVars, files } = credentials;
    // An entry with another mode, or none, would be neither withheld nor masked, and a name that is
    // not a variable name, such as one with a space, matches no variable, which stays visible.
    const protects = (v: Record<string, unknown>) => v.mode === 'deny' || v.mode === 'mask';
    const isVariable = (v: unknown) => isObject(v) && typeof v.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name) && protects(v);
    if (envVars !== undefined && !(Array.isArray(envVars) && envVars.every(isVariable))) {
      return 'its sandbox.credentials.envVars is not a list of variables, each with a variable name and mode deny or mask';
    }
    const isFile = (f: unknown) => isObject(f) && typeof f.path === 'string' && f.path !== '' && protects(f);
    if (files !== undefined && !(Array.isArray(files) && files.every(isFile))) {
      return 'its sandbox.credentials.files is not a list of files, each with a path and mode deny or mask';
    }
  }
  if (policy.permissions !== undefined) {
    if (!isObject(policy.permissions)) return 'its permissions are not an object';
    if (policy.permissions.deny !== undefined && !isStrings(policy.permissions.deny)) return 'its permissions.deny is not a list of rules';
  }
  return null;
}

// The policy's lists a developer adds to in their own ~/.claude/settings.json, under Claude Code's
// own keys, so that the same file serves Claude Code's sandbox.
const FILESYSTEM_LISTS = ['allowRead', 'allowWrite', 'denyRead', 'denyWrite'] as const;
const NETWORK_LISTS = ['allowedDomains', 'deniedDomains', 'allowUnixSockets', 'allowMachLookup'] as const;

// A path of a filesystem list as Claude Code reads one in user settings: / or // from the root, ~/
// from the home folder, anything else from the Claude Code configuration folder, and a trailing /
// dropped.
function userPath(entry: string, home: string, configDir: string): string {
  const path = entry.startsWith('/') || entry === '~' || entry.startsWith('~/') ? entry.replace(/^\/\//, '/') : resolve(configDir, entry);
  return path.replace(/(.)\/+$/, '$1');
}

// Whether an entry opens everything: a bare *, with or without a port, or, in a list of paths, the
// home folder or a folder above it, / and /Users among them.
function opensEverything(entry: string, home: string, isPath: boolean): boolean {
  if (entry.replace(/:[0-9]+$/, '') === '*') return true;
  if (!isPath) return false;
  const path = normalize(expandHome(entry, home)).replace(/\/\*\*$/, '').replace(/\/+$/, '') || '/';
  return path.startsWith('/') && within(home, path, true);
}

// The policy with the developer's own entries added to its lists, as Claude Code merges the lists of
// its settings layers. An entry that opens everything is left out; everything else is the
// developer's to answer for, as it is in Claude Code's sandbox. A file that is not settings, or has
// one of these lists in another shape, adds nothing.
export function withDeveloperSettings(policy: SandboxSettings, developer: unknown, home: string, configDir = join(home, '.claude')): SandboxSettings {
  const sandbox = isObject(developer) ? developer.sandbox : undefined;
  if (!isObject(sandbox)) return policy;
  const { filesystem = {}, network = {} } = sandbox;
  if (!isObject(filesystem) || !isObject(network)) return policy;
  const lists = [...FILESYSTEM_LISTS.map(key => filesystem[key]), ...NETWORK_LISTS.map(key => network[key])];
  if (!lists.every(list => list === undefined || isStrings(list))) return policy;
  const merged = structuredClone(policy);
  const sb = (merged.sandbox ??= {});
  const fs = (sb.filesystem ??= {});
  const net = (sb.network ??= {});
  for (const key of FILESYSTEM_LISTS) {
    // A * is left out as written, before it would be read from ~/.claude.
    const allow = key.startsWith('allow');
    const entries = ((filesystem[key] ?? []) as string[])
      .filter(entry => !allow || entry !== '*')
      .map(entry => userPath(entry, home, configDir))
      .filter(entry => !allow || !opensEverything(entry, home, true));
    if (entries.length > 0) fs[key] = [...(fs[key] ?? []), ...entries];
  }
  for (const key of NETWORK_LISTS) {
    const entries = ((network[key] ?? []) as string[]).filter(entry => key === 'deniedDomains' || !opensEverything(entry, home, key === 'allowUnixSockets'));
    if (entries.length > 0) net[key] = [...(net[key] ?? []), ...entries];
  }
  return merged;
}

// Why sandboxed commands could reach the helper's socket under this configuration, or null. One
// that could would be able to tell the helper that a call outside the sandbox ran in it.
// sandbox-runtime has no deny for sockets, so the helper refuses instead. `real` resolves links.
// A relative entry is refused: it would mean another folder for every working directory.
export function socketProblem(socket: string, config: SandboxRuntimeConfig, home: string, real: (p: string) => string): string | null {
  const path = join(real(dirname(socket)), basename(socket));
  const relative = (config.network.allowUnixSockets ?? []).find(entry => !expandHome(entry, home).startsWith('/'));
  if (relative !== undefined) return `allowUnixSockets names ${relative}, which is not an absolute path`;
  const connectable = (config.network.allowUnixSockets ?? []).find(entry => {
    const root = real(expandHome(entry, home).replace(/\/\*\*$/, ''));
    return root === '/' || path === root || path.startsWith(`${root}/`);
  });
  return connectable ? `${path} is under ${connectable}, whose sockets sandboxed commands may use` : null;
}

// A command reads what allowRead opens and writes what allowWrite opens, with the jobs folder of
// configDir, the session's Claude Code configuration folder, and tmpDir, the TMPDIR
// sandbox-runtime gives commands: the folder a call starts in opens nothing of
// its own. sandbox-runtime closes some paths of its own below that folder, and extraRules opens
// them again there when allowWrite opens the folder; its rules allow writes, so they are left out
// for a folder that cannot be written. `real` resolves links, as /tmp to /private/tmp, for that
// decision; a pattern in allowWrite does not count for it. helperFolder, the helper's socket
// folder, cannot be written whatever the policy opens: a socket a command put there would decide
// what runs outside the sandbox. Nor can the paths in protect, the installed copy and the user's
// policy folder, whose code and policy decide what the sandbox allows; they can be read, so that
// nosandbox runs, as a refusal, where it is not a call's first word, and Claude can read the policy.
// configDir is opened for reading and its own files closed, see claudeCodeFiles. Under another
// configuration folder than ~/.claude, ~/.claude is closed to reads, and linked, what the folder
// links into it (linkedIntoDefault in host.ts), is opened again.
export function buildConfig(
  policy: SandboxSettings,
  {
    cwd,
    home,
    helperFolder,
    tmpDir,
    protect = [],
    configDir = join(home, '.claude'),
    linked = [],
    real = (p: string) => p,
  }: {
    cwd: string;
    home: string;
    helperFolder?: string;
    tmpDir?: string;
    protect?: readonly string[];
    configDir?: string;
    linked?: readonly string[];
    real?: (p: string) => string;
  },
): BuiltConfig {
  const sb = policy.sandbox ?? {};
  const fs = sb.filesystem ?? {};
  const net = sb.network ?? {};
  const deny = policy.permissions?.deny ?? [];
  const closedPorts = net.deniedLocalPorts ?? [];

  const claude = claudeCodeFiles(configDir, home);
  const helperWrites = [...claude.write, ...(tmpDir ? [tmpDir] : [])];
  const writeRoots = [...(fs.allowWrite ?? []).filter(p => !/[*?[]/.test(p)).map(p => expandHome(p, home)), ...helperWrites];
  const under = (p: string, root: string) => root === '/' || p === root || p.startsWith(`${root}/`);
  const writable = (p: string) => writeRoots.some(root => under(p, root) || under(real(p), real(root)));

  // Paths the helper adds are literal: a folder named `feature[1]` is not a glob.
  const literal = (path: string) => ({ path, literal: true as const });
  const policyWriteDenies = [...(fs.denyWrite ?? []), ...ruleTargets(deny, 'Edit')].map(p => expandHome(p, home));
  const config: SandboxRuntimeConfig = {
    network: {
      allowedDomains: net.allowedDomains ?? [],
      // The proxy runs outside Seatbelt and checks deniedDomains before allowedDomains, so each
      // closed port is denied to it here, in every spelling, whatever allowedDomains names.
      deniedDomains: [...(net.deniedDomains ?? []), ...closedPorts.flatMap(port => LOOPBACK_SPELLINGS.map(host => `${host}:${port}`))],
      allowUnixSockets: net.allowUnixSockets,
      allowLocalBinding: net.allowLocalBinding,
      allowMachLookup: net.allowMachLookup,
    },
    filesystem: {
      // sandbox-runtime's own switch for .git/config, which git writes for `push -u`, a branch's
      // upstream and remotes. It is read from the configuration sandbox-runtime is set up with.
      allowGitConfig: true,
      denyRead: [...(fs.denyRead ?? []), ...ruleTargets(deny, 'Read'), ...claude.closed.map(literal)],
      allowRead: [...(fs.allowRead ?? []), ...claude.read.map(literal), ...linked.map(literal), ...protect.map(literal)],
      allowWrite: [...(fs.allowWrite ?? []), ...helperWrites.map(literal)],
      denyWrite: [
        ...(fs.denyWrite ?? []),
        ...ruleTargets(deny, 'Edit'),
        ...claude.denyWrite.map(literal),
        ...(helperFolder ? [literal(helperFolder)] : []),
        ...protect.map(literal),
      ],
    },
    enableWeakerNetworkIsolation: sb.enableWeakerNetworkIsolation,
    allowAppleEvents: sb.allowAppleEvents,
  };
  // A masked credential is closed instead, as a deny. sandbox-runtime takes a variable's stand-in
  // from the helper's own environment, which every session shares and which is not the call's, so
  // a call the helper had no value for would see its real one. It denies a masked file on macOS
  // only when the file exists as the call is wrapped, so one created later would be readable.
  const asDeny = <T extends { mode: string }>(entries: T[]) => entries.map(e => (e.mode === 'mask' ? { ...e, mode: 'deny' as const } : e));
  const { envVars, files, ...rest } = sb.credentials ?? {};
  const claudeFiles = claude.denyRead.map(path => ({ mode: 'deny' as const, path }));
  config.credentials = { ...rest, ...(envVars ? { envVars: asDeny(envVars) } : {}), files: [...asDeny(files ?? []), ...claudeFiles] };
  return { config, openRoots: writable(cwd) ? [cwd] : [], policyWriteDenies, closedPorts };
}

// What the sandbox opens and closes of a Claude Code configuration folder, ~/.claude unless
// CLAUDE_CONFIG_DIR names another, as Claude Code's own sandbox does of its own: the folder is read,
// the shell snapshots Claude Code sources before every Bash call among it; its login file and
// backups are closed to reads, as credential files, so that no allowRead opens them; its settings,
// remote settings, login file and plugins are closed to writes; and its jobs folder, where Claude
// Code restarts a background session from, is opened for writing. Under another folder, ~/.claude,
// the default folder, is another account's and is closed to reads, as a denyRead entry, so that an
// allowRead inside it, such as what the folder links into it, opens that part again.
export function claudeCodeFiles(
  configDir: string,
  home: string,
): { read: string[]; denyRead: string[]; denyWrite: string[]; write: string[]; closed: string[] } {
  const at = (name: string) => join(configDir, name);
  const defaultDir = join(home, '.claude');
  return {
    read: [configDir],
    denyRead: [at('.claude.json'), at('backups')],
    denyWrite: [at('settings.json'), at('remote-settings.json'), at('.claude.json'), at('plugins')],
    write: [at('jobs')],
    closed: configDir === defaultDir ? [] : [defaultDir],
  };
}

// The policy with its paths under ~/.claude moved to the session's configuration folder, so that what
// the policy says of ~/.claude it says of the folder a session runs under. The developer's settings
// are not moved: there a path means what it says, so that one can open part of ~/.claude again.
export function forConfigDir(policy: SandboxSettings, configDir: string, home: string): SandboxSettings {
  const defaultDir = join(home, '.claude');
  if (configDir === defaultDir) return policy;
  const move = (p: string) => (p === '~/.claude' || p === defaultDir ? configDir : p.startsWith('~/.claude/') ? join(configDir, p.slice('~/.claude/'.length)) : p.startsWith(`${defaultDir}/`) ? join(configDir, p.slice(defaultDir.length + 1)) : p);
  const moved = structuredClone(policy);
  const fs = moved.sandbox?.filesystem;
  if (fs) for (const key of ['allowRead', 'allowWrite', 'denyRead', 'denyWrite'] as const) if (fs[key]) fs[key] = fs[key].map(move);
  const files = moved.sandbox?.credentials?.files;
  if (files) for (const file of files) file.path = move(file.path);
  return moved;
}

// The Claude Code configuration folder a session runs under: CLAUDE_CONFIG_DIR, as Claude Code
// reads it, without a trailing /, or ~/.claude when it is unset or empty.
export function configDirOf(value: string | undefined, home: string): string {
  return value ? value.replace(/(.)\/+$/, '$1') : join(home, '.claude');
}

// Why the sandbox must not take its settings from this configuration folder, or null. The folder's
// settings.json adds to the policy, excludedCommands included, so a folder whose settings.json a
// sandboxed command could have written would let a command decide what runs outside the sandbox.
// So the folder must be absolute, and its settings.json closed to commands by the policy alone:
// policy is the policy without the developer's settings, which the folder itself would supply.
export function configDirProblem(policy: SandboxSettings, configDir: string, check: FileCheck): string | null {
  if (!configDir.startsWith('/')) return `CLAUDE_CONFIG_DIR is ${configDir}, which is not an absolute path`;
  const built = buildConfig(policy, { cwd: '/var/empty', home: check.home });
  const settings = join(configDir, 'settings.json');
  if (writeRefusal(built, settings, check) === null) {
    return `the Claude Code configuration folder ${configDir} lies where sandboxed commands may write, so its settings.json could have been written by one`;
  }
  return null;
}

type PathEntry = string | { path: string };

interface FileCheck {
  home: string;
  // An allow entry as Seatbelt matches it, with the links in it resolved, but for one to a folder
  // above the entry, which would widen it.
  resolve: (p: string) => string;
  // A deny entry with every link in it followed, as sandbox-runtime resolves a deny; resolve when
  // not given.
  resolveDeny?: (p: string) => string;
  // The path a tool names, where it really is: every link in it followed.
  resolveTarget: (p: string) => string;
}

// An entry of the policy's path lists as the file check matches it: home expanded, as written and
// with its links resolved, and whether it is a glob, which a { path } entry never is.
function entryForms(entry: PathEntry, check: FileCheck, deny = false): { name: string; forms: string[]; glob: boolean } {
  const name = typeof entry === 'string' ? entry : entry.path;
  // A trailing /** names the folder and everything below it, as sandbox-runtime strips it.
  const written = typeof entry === 'string' ? expandHome(entry.replace(/\/\*\*$/, '') || '/', check.home) : entry.path;
  const resolve = deny ? (check.resolveDeny ?? check.resolve) : check.resolve;
  return { name, forms: [...new Set([written, resolve(written)])], glob: typeof entry === 'string' && /[*?[]/.test(written) };
}

// Whether path is root or below it. A deny is matched in any letter case, since a Mac's disk ignores
// case by default and a name that does not exist yet keeps the case it is written in.
function within(path: string, root: string, anyCase = false): boolean {
  const [p, r] = anyCase ? [path.toLowerCase(), root.toLowerCase()] : [path, root];
  return r === '/' || p === r || p.startsWith(`${r}/`);
}

// Whether path lies below root, root itself excluded, / included.
const below = (path: string, root: string) => (root === '/' ? path !== '/' : path.startsWith(`${root}/`));

interface Forms {
  forms: string[];
}
interface Entry extends Forms {
  glob: boolean;
}

// Each spelling of an entry, as written and with its links resolved, as an entry of its own:
// sandbox-runtime gives every spelling a rule of its own, so one may be opened again where another
// stays closed.
const spellings = <T extends Forms>(entry: T): T[] => entry.forms.map(form => ({ ...entry, forms: [form] }));

// Whether one entry lies strictly below another, or at it or below it.
const strictlyInside = (inner: Forms, outer: Forms) => inner.forms.some(i => outer.forms.some(o => below(i, o)));
const atOrInside = (inner: Forms, outer: Forms) => inner.forms.some(i => outer.forms.some(o => within(i, o)));

// Whether a glob matches target, and with tail everything below a match too. The s flag lets its .
// match a newline, which a name may hold. A pattern that is no valid expression, as [user-id] with
// its reversed range is not, matches nothing, as sandbox-runtime reads an invalid set as text.
function globMatches(form: string, target: string, flags: string, tail: boolean): boolean {
  try {
    return new RegExp(`^${globSource(form)}${tail ? '(/.*)?' : ''}$`, flags).test(target);
  } catch {
    return false;
  }
}

// A deny covers its path and everything below it, in any letter case. A glob deny covers what its
// pattern matches and everything below, as sandbox-runtime's deny expressions do, and the path it
// spells, as sandbox-runtime reads ~/Code/app/[id] as both.
function denies({ forms, glob }: Entry, target: string): boolean {
  return forms.some(form => within(target, form, true) || (glob && globMatches(form, target, 'is', true)));
}

// An allow covers its path and everything below it. A glob allow covers only what its pattern
// matches, as sandbox-runtime matches a glob allow exactly, or with subtree everything below a match
// as well, as Claude Code's own folders take.
function opens({ forms, glob }: Entry, target: string, subtree = false): boolean {
  return forms.some(form => (glob ? globMatches(form, target, 's', subtree) : within(target, form)));
}

// The path a tool names as the check matches it, or why it cannot be checked.
// The data volume's own names for the folders the root shows by shorter ones, /Users and /Volumes
// among them. Seatbelt matches the short name, so a command's read of
// /System/Volumes/Data/Users/<name>/Documents is refused, but realpath keeps the long one, which no
// deny spells. A path there is refused instead: each has a shorter name to give.
const DATA_VOLUME = '/System/Volumes/Data';

// A path must be plain, absolute and already in normal form, since dropping a .. as text puts it
// somewhere else than the kernel does when a link comes before it.
function targetOf(path: string, check: FileCheck): { target: string } | { refusal: string } {
  if (!path.startsWith('/') || normalize(path) !== path) {
    return { refusal: `'${path}' is not a plain absolute path: give it from / with no ~, . or .. parts` };
  }
  let target: string;
  try {
    target = check.resolveTarget(path);
  } catch (e) {
    return { refusal: e instanceof Error ? e.message : String(e) };
  }
  if (within(target, DATA_VOLUME, true)) {
    return { refusal: `${path} is under ${DATA_VOLUME}, the data volume's own name for folders such as /Users: give the shorter name, as /Users/… for ${DATA_VOLUME}/Users/…` };
  }
  return { target };
}

// Why Claude's file tools may not write path, or null. They may write what a sandboxed command may,
// which built is the configuration for, and Claude Code's own folders, ownFolders, which only its
// tools write. A deny closes a path in either. sandbox-runtime's own protections below the folder a
// call starts in, .gitconfig and the shell startup files, are not repeated: the package does not
// export them.
export function writeRefusal(built: BuiltConfig, path: string, check: FileCheck & { ownFolders?: readonly string[] }): string | null {
  const of = targetOf(path, check);
  if ('refusal' in of) return of.refusal;
  const { allowWrite, denyWrite } = built.config.filesystem;
  const deny = denyWrite.find(entry => denies(entryForms(entry, check, true), of.target));
  if (deny !== undefined) return `${path} is closed to sandboxed commands by ${entryForms(deny, check, true).name}`;
  const opened =
    allowWrite.some(entry => opens(entryForms(entry, check), of.target)) || (check.ownFolders ?? []).some(entry => opens(entryForms(entry, check), of.target, true));
  if (!opened) {
    return `${path} is outside what sandboxed commands may write`;
  }
  return null;
}

// What closes paths to a command's reads: denyRead and the credential files.
function readDenies(built: BuiltConfig, check: FileCheck) {
  const credentialFiles = (built.config.credentials?.files ?? []).map(file => ({ ...entryForms(file.path, check, true), credential: true }));
  return [...built.config.filesystem.denyRead.map(entry => ({ ...entryForms(entry, check, true), credential: false })), ...credentialFiles];
}

// What opens paths to a command's reads again: allowRead, whose globs open nothing.
function readAllows(built: BuiltConfig, check: FileCheck) {
  return (built.config.filesystem.allowRead ?? []).map(entry => entryForms(entry, check)).filter(allow => !allow.glob);
}

// A deny strictly inside an allowRead is final, as globs and credential files always are; any other
// is opened again by an allowRead at it or inside it, as sandbox-runtime emits the allows after the
// denies and re-emits only the literal denies nested in one.
function isFinal(deny: Entry & { credential: boolean }, allows: readonly Entry[]): boolean {
  return deny.glob || deny.credential || allows.some(allow => strictlyInside(deny, allow));
}

// Why Claude's file tools may not read path, or null. They may read what a sandboxed command may:
// everything but what denyRead and the credential files close, where an allowRead inside a closed
// folder opens it again, and a deny inside an allowRead closes it for good, the order
// sandbox-runtime gives its read rules. A glob in denyRead and a credential file close what they
// match whatever allowRead opens, and a glob in allowRead opens nothing, so where the rule is
// simpler than sandbox-runtime's, it refuses. The listings of the home folder and of Application Support that policy/extra-rules.sb
// opens are left out: Claude's Read tool reads files, not folders.
export function readRefusal(built: BuiltConfig, path: string, check: FileCheck): string | null {
  const of = targetOf(path, check);
  if ('refusal' in of) return of.refusal;
  const allows = readAllows(built, check).flatMap(spellings);
  for (const deny of readDenies(built, check).flatMap(spellings)) {
    if (!denies(deny, of.target)) continue;
    const opened = !isFinal(deny, allows) && allows.some(allow => atOrInside(allow, deny) && opens(allow, of.target));
    if (!opened) return `${path} is closed to sandboxed commands by ${deny.name}`;
  }
  return null;
}

// Why Grep or Glob may not search below path, or null. The folder must be readable, and no deny may
// close anything below it, since a search reaches every file there and the check sees only the
// folder: / holds /Users, and ~/.claude holds ~/.claude/backups. A glob in denyRead holds the
// folders its pattern starts in, and a search anywhere in them is refused as well.
export function searchRefusal(built: BuiltConfig, path: string, check: FileCheck): string | null {
  const refusal = readRefusal(built, path, check);
  if (refusal) return refusal;
  const of = targetOf(path, check);
  if ('refusal' in of) return of.refusal;
  if (within(DATA_VOLUME, of.target, true)) return `${path} holds ${DATA_VOLUME}, the data volume's own name for /Users, and a search would reach it`;
  const allows = readAllows(built, check).flatMap(spellings);
  for (const deny of readDenies(built, check).flatMap(spellings)) {
    // A deny that an allowRead equal to it opens again whole closes nothing below the folder.
    if (!isFinal(deny, allows) && allows.some(allow => atOrInside(allow, deny) && atOrInside(deny, allow))) continue;
    const reached = deny.forms.some(form => {
      if (!deny.glob) return within(form, of.target, true);
      const fixed = form.slice(0, form.search(/[*?[]/));
      const root = fixed.slice(0, fixed.lastIndexOf('/')) || '/';
      return within(root, of.target, true) || within(of.target, root, true);
    });
    if (reached) return `${path} holds ${deny.name}, which is closed to sandboxed commands, and a search would reach it`;
  }
  return null;
}

// The project settings files whose excludedCommands apply to a command run in cwd: Claude Code
// merges excludedCommands from every settings layer, and with its own sandbox off nothing else
// reads a repository's list. Both the repository's root and cwd are named, since a session can
// start in either; the helper reads each existing file once. A .claude/settings.local.json is not
// among them: it is gitignored, and a sandboxed command can write it, so an exclusion written
// there would let the next matching call out of the sandbox without anyone seeing it.
export function projectSettingsFiles(cwd: string, git: GitRepository | null): string[] {
  const dirs = [...new Set([...(git ? [git.toplevel] : []), cwd])];
  return dirs.map(dir => join(dir, '.claude', 'settings.json'));
}

// The excludedCommands of every settings layer, each pattern once.
export function exclusionPatterns(layers: readonly (SandboxSettings | null)[]): string[] {
  return [...new Set(layers.flatMap(layer => layer?.sandbox?.excludedCommands ?? []))];
}

// A write deny as a Seatbelt filter: a path as a subpath, a glob as the regex sandbox-runtime
// would make of it.
export function denyFilter(entry: string | { path: string; literal: true }): string {
  if (typeof entry !== 'string') return `(subpath ${JSON.stringify(entry.path)})`;
  if (!/[*?[]/.test(entry)) return `(subpath ${JSON.stringify(entry)})`;
  return `(regex #"^${globSource(entry)}(/.*)?$")`;
}

// A glob as the regex sandbox-runtime would make of it, `**` crossing folders and `*` and `?`
// staying within one.
function globSource(pattern: string): string {
  let rx = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i);
    if (pattern.startsWith('**/', i)) {
      rx += '(.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      rx += '.*';
      i += 1;
    } else if (c === '*') rx += '[^/]*';
    else if (c === '?') rx += '[^/]';
    else if (c === '[' && pattern.includes(']', i + 2)) {
      // A bracket set stays a set, as sandbox-runtime reads it: `[12]` is 1 or 2, and a leading
      // `^` is one of its members, not a negation.
      const end = pattern.indexOf(']', i + 2);
      rx += `[${pattern.slice(i + 1, end).replace(/\\/g, '\\\\').replace(/^\^/, '\\^')}]`;
      i = end;
    } else rx += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return rx;
}

// The static rules file followed by the rules that open paths under each root, and then the
// policy's write denies again: Seatbelt applies the last rule that matches, so without them an
// opening would override a deny on the same path, such as one on a file in a checkout's
// .vscode.
export function extraRules(
  roots: readonly string[],
  base: string,
  policyWriteDenies: readonly (string | { path: string; literal: true })[] = [],
  closedPorts: readonly number[] = [],
): string {
  const opened = roots.flatMap(root =>
    OPENED_IN_CHECKOUTS.map(rx => `(allow ${WRITE_OPERATIONS} (require-all (subpath ${JSON.stringify(root)}) (regex #"${rx}")))`),
  );
  // Without a root there is nothing to create: an allow with no path in it would allow it anywhere.
  const created = roots.flatMap(root => [join(root, '.claude'), join(root, '.git')].map(p => `(literal ${JSON.stringify(p)})`));
  return [
    base,
    ...(closedPorts.length > 0
      ? [
          "; The ports on localhost the policy's deniedLocalPorts closes, to the command's own connections. buildConfig denies them to the proxy.",
          `(deny network-outbound ${closedPorts.map(port => `(remote ip "localhost:${port}")`).join(' ')})`,
        ]
      : []),
    '; What sandbox-runtime closes in the checkouts of its own that this sandbox opens: IDE folders, .mcp.json, .claude/commands and agents, .git/hooks and .gitmodules.',
    ...opened,
    ...(created.length > 0
      ? [
          '; A checkout without .claude or .git can create one, so git init works there. sandbox-runtime still keeps them from being removed or renamed.',
          `(allow file-write-create ${created.join(' ')})`,
        ]
      : []),
    ...(policyWriteDenies.length > 0
      ? ['; What the policy closes stays closed.', `(deny ${WRITE_OPERATIONS} ${policyWriteDenies.map(denyFilter).join(' ')})`]
      : []),
  ].join('\n');
}

// sandbox-runtime's wrapped command is `… sandbox-exec -p '<profile>' <shell> -c …`, the profile
// single-quoted. Returns the command with the rules at the end of the profile, or null when the
// profile cannot be found.
export function injectRules(wrapped: string, rules: string): string | null {
  const quoted = rules.replaceAll("'", `'"'"'`);
  const out = wrapped.replace(
    /(sandbox-exec -p '(?:[^']|'"'"')*)('\s+(?:'[^']*'|"[^"]*"|[^\s'"])+ -c )/,
    (_match, profile: string, rest: string) => `${profile}\n${quoted}\n${rest}`,
  );
  return out === wrapped ? null : out;
}

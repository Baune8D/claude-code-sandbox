// Turning the sandbox's configuration, merged from Claude Code's settings layers (lib/settings.ts),
// into a sandbox-runtime configuration and Seatbelt text appended to the generated profile, and
// deciding what Claude's file tools may reach from it.

import type { SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime';
import { basename, dirname, join, normalize } from 'node:path';

// The parts of a Claude Code settings file the sandbox reads: Claude Code's own sandbox keys, and
// a few of this sandbox's own, which Claude Code does not know: network.deniedLocalPorts and seatbelt.profiles.
export interface SandboxSettings {
  permissions?: {
    deny?: string[];
  };
  sandbox?: {
    allowAppleEvents?: boolean;
    enableWeakerNetworkIsolation?: boolean;
    // Claude Code's managed-only switch; false limits what a project's settings may open.
    allowUnsandboxedCommands?: boolean;
    excludedCommands?: string[];
    credentials?: SandboxRuntimeConfig['credentials'];
    filesystem?: {
      allowRead?: string[];
      allowWrite?: string[];
      denyRead?: string[];
      denyWrite?: string[];
      allowManagedReadPathsOnly?: boolean;
    };
    network?: {
      allowedDomains?: string[];
      deniedDomains?: string[];
      allowUnixSockets?: string[];
      allowLocalBinding?: boolean;
      allowMachLookup?: string[];
      allowManagedDomainsOnly?: boolean;
      // This sandbox's own key: the ports on localhost closed to commands and to sandbox-runtime's
      // proxy alike. buildConfig and extraRules write it out.
      deniedLocalPorts?: number[];
    };
    // This sandbox's own key: the files of Seatbelt rules appended to the profile after
    // sandbox-runtime's, in the order the layers name them.
    seatbelt?: {
      profiles?: string[];
    };
  };
}

// The repository a command runs in, from `git rev-parse --show-toplevel --git-common-dir`.
export interface GitRepository {
  toplevel: string;
  commonDir: string;
}

interface Literal {
  path: string;
  literal: true;
}

// A Seatbelt profile the configuration names: its path, and the rules it holds, as read.
export interface Profile {
  path: string;
  text: string;
}

export interface BuiltConfig {
  config: SandboxRuntimeConfig;
  // The configuration's write denies, home expanded, which extraRules states again before the
  // profiles: sandbox-runtime re-allows creating and removing files in every allowWrite root with
  // rules that name those operations, which outrank its denies of file-write*.
  writeDenies: string[];
  // The sandbox's own files, which extraRules closes to writes again after the configuration's
  // Seatbelt profiles: the configuration folder's files that decide what the sandbox does, the
  // helpers' folder, the installed copy and closeWrites.
  protectedWrites: Literal[];
  // The folder a call starts in when allowWrite opens it, and nothing otherwise: the profiles'
  // WRITABLE_CWD.
  openRoots: string[];
  // The configuration's deniedLocalPorts, which extraRules closes to the command's own connections.
  closedPorts: number[];
}

// Each spelling of loopback a request through sandbox-runtime's proxy can name: a deniedDomains
// entry matches the address as the request names it, once sandbox-runtime has put it in its short
// form, and a connection to 0.0.0.0 or [::] reaches a server listening on loopback.
export const LOOPBACK_SPELLINGS: readonly string[] = ['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]'];

// sandbox-runtime denies file-write-create and file-write-unlink in rules of their own, and a
// later file-write* rule does not override those, so an override names all three operations.
export const WRITE_OPERATIONS = 'file-write* file-write-create file-write-unlink';

// Every operation that changes a file, each by name: a rule naming an operation outranks one naming
// a wildcard of it, so the sandbox's own files are closed with all of them, after the profiles,
// which could allow any one by name.
export const ALL_WRITE_OPERATIONS =
  'file-write* file-write-acl file-write-create file-write-data file-write-flags file-write-mode file-write-owner file-write-setugid file-write-times file-write-unlink file-write-xattr file-link';

// The folders above path, / left out: moving one aside and another into its place would put other
// files at the paths below it.
const foldersAbove = (path: string): string[] => {
  const out: string[] = [];
  for (let dir = dirname(path); dir !== '/' && dir !== dirname(dir); dir = dirname(dir)) out.push(dir);
  return out;
};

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

// A command reads what allowRead opens and writes what allowWrite opens, with tmpDir, the TMPDIR
// sandbox-runtime gives commands, and what Claude Code's own features need: its configuration folder
// read, but for its secrets (claudeCodeNeeds), and what the folder links into ~/.claude, linked, read
// too; folders, the project and its worktrees (projectFolders in host.ts), read and written; its jobs folder, scratch, the scratchpad folder, and cwdFile, the file the call writes its
// working directory to, written. The folder a call starts in opens nothing of its own. openRoots
// names that folder when allowWrite opens it, for the profiles' WRITABLE_CWD. `real` resolves links,
// as /tmp to /private/tmp, for that decision; a pattern in allowWrite does not count for it. helperFolder, the helper's socket
// folder, cannot be written whatever the configuration opens: a socket a command put there would
// decide what runs outside the sandbox. Nor can protect, the installed copy, whose code decides what
// the sandbox allows, and which can be read, so that nosandbox runs, as a refusal, where it is not a
// call's first word; nor closeWrites, the project's settings files, which configure the sandbox.
// The configuration folder's files that decide what the sandbox does are closed to writes too, see
// configFolderFiles. Nothing else is opened or closed here: the rest is the configuration's.
export function buildConfig(
  settings: SandboxSettings,
  {
    cwd,
    home,
    helperFolder,
    tmpDir,
    protect = [],
    closeWrites = [],
    configDir = join(home, '.claude'),
    scratch,
    cwdFile,
    linked = [],
    folders = [],
    real = (p: string) => p,
  }: {
    cwd: string;
    home: string;
    helperFolder?: string;
    tmpDir?: string;
    protect?: readonly string[];
    closeWrites?: readonly string[];
    configDir?: string;
    scratch?: string;
    cwdFile?: string;
    linked?: readonly string[];
    folders?: readonly string[];
    real?: (p: string) => string;
  },
): BuiltConfig {
  const sb = settings.sandbox ?? {};
  const fs = sb.filesystem ?? {};
  const net = sb.network ?? {};
  const deny = settings.permissions?.deny ?? [];
  const closedPorts = net.deniedLocalPorts ?? [];

  const configFiles = configFolderFiles(configDir, home);
  const claude = claudeCodeNeeds(configDir);
  const helperWrites = [...folders, ...(tmpDir ? [tmpDir] : []), ...claude.write, ...(scratch ? [scratch] : []), ...(cwdFile ? [cwdFile] : [])];
  const writeRoots = [...(fs.allowWrite ?? []).filter(p => !/[*?[]/.test(p)).map(p => expandHome(p, home)), ...helperWrites];
  const under = (p: string, root: string) => root === '/' || p === root || p.startsWith(`${root}/`);
  const writable = (p: string) => writeRoots.some(root => under(p, root) || under(real(p), real(root)));

  // Paths the helper adds are literal: a folder named `feature[1]` is not a glob.
  const literal = (path: string) => ({ path, literal: true as const });
  const writeDenies = [...(fs.denyWrite ?? []), ...ruleTargets(deny, 'Edit')].map(p => expandHome(p, home));
  const protectedWrites = [...configFiles, ...(helperFolder ? [helperFolder] : []), ...protect, ...closeWrites].map(literal);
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
      // A secret the configuration's allowRead names by its very path is the developer's to open.
      denyRead: [...(fs.denyRead ?? []), ...ruleTargets(deny, 'Read'), ...claude.denyRead.filter(p => !(fs.allowRead ?? []).some(a => expandHome(a, home) === p)).map(literal)],
      allowRead: [...(fs.allowRead ?? []), ...folders.map(literal), ...claude.read.map(literal), ...linked.map(literal), ...protect.map(literal)],
      allowWrite: [...(fs.allowWrite ?? []), ...helperWrites.map(literal)],
      denyWrite: [
        ...(fs.denyWrite ?? []),
        ...ruleTargets(deny, 'Edit'),
        ...configFiles.map(literal),
        ...(helperFolder ? [literal(helperFolder)] : []),
        ...protect.map(literal),
        ...closeWrites.map(literal),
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
  config.credentials = { ...rest, ...(envVars ? { envVars: asDeny(envVars) } : {}), files: asDeny(files ?? []) };
  return { config, writeDenies, protectedWrites, openRoots: writable(cwd) ? [cwd] : [], closedPorts };
}

// What Claude Code's own features need of its configuration folder, which the sandbox opens whatever
// the configuration says, so that they work where it closes the home folder: the folder is read, the
// shell snapshot Claude Code sources before every Bash call, the skills and plugins a command runs and
// the output Claude is told to read among it; and its jobs folder, where Claude Code restarts a
// background session from, is written. The folder's own secrets stay closed to reads, as denyRead
// entries, which buildConfig leaves out where the configuration's allowRead names the very path: its
// login file, its backups and the IDE connection files in ide, which hold the tokens of the IDEs'
// servers.
export function claudeCodeNeeds(configDir: string): { read: string[]; denyRead: string[]; write: string[] } {
  const at = (name: string) => join(configDir, name);
  return { read: [configDir], denyRead: [at('.claude.json'), at('backups'), at('ide')], write: [at('jobs')] };
}

// The files of a Claude Code configuration folder, ~/.claude unless CLAUDE_CONFIG_DIR names another,
// that decide what the sandbox does or whether it is on, which the sandbox closes to writes: its
// settings.json, the user layer of the configuration and where the sandbox may be switched on; its
// remote-settings.json, the server's settings, which Claude Code ranks above the files that switch it
// on; and its .claude.json, Claude Code's record of the projects it trusts, whose settings count, as
// ~/.claude.json is for the default folder. Nothing else of the folder is opened or closed here.
export function configFolderFiles(configDir: string, home: string): string[] {
  const at = (name: string) => join(configDir, name);
  return [...new Set([at('settings.json'), at('remote-settings.json'), at('.claude.json'), join(home, '.claude.json')])];
}

// The Claude Code configuration folder a session runs under: CLAUDE_CONFIG_DIR, as Claude Code
// reads it, without a trailing /, or ~/.claude when it is unset or empty.
export function configDirOf(value: string | undefined, home: string): string {
  return value ? value.replace(/(.)\/+$/, '$1') : join(home, '.claude');
}

// Why the sandbox must not take its settings from this configuration folder, or null. The folder's
// settings.json and its .claude.json, which records what Claude Code trusts, decide what the sandbox
// allows, excludedCommands included, so a folder a sandboxed command could have written would let a
// command decide what runs outside the sandbox. So the folder must be absolute, and its settings.json
// closed to commands by the other layers: settings is the configuration without the folder's own,
// which would supply it.
export function configDirProblem(settings: SandboxSettings, configDir: string, check: FileCheck): string | null {
  if (!configDir.startsWith('/')) return `CLAUDE_CONFIG_DIR is ${configDir}, which is not an absolute path`;
  const built = buildConfig(settings, { cwd: '/var/empty', home: check.home });
  if (writeRefusal(built, join(configDir, 'settings.json'), check) === null) {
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
// simpler than sandbox-runtime's, it refuses. What the configuration's Seatbelt profiles open or
// close is left out: the check reads no Seatbelt rules.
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

// A deny as a Seatbelt filter: a path as a subpath, a glob as the regex sandbox-runtime would make of
// it.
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

// What the sandbox appends to sandbox-runtime's profile, in this order: the closed ports and the
// configuration's write denies, which sandbox-runtime's own rules would let a file be created
// against; the configuration's Seatbelt profiles, after the variables they may use; and the
// sandbox's own files, closed to every write operation, the folders above them to being moved or
// replaced, and the helpers' sockets to connections. Seatbelt applies the last rule that matches,
// and one that names an operation before one that names a wildcard of it, so the denies name the
// operations they close, and a profile can open or close anything else, but not the sandbox
// itself. With
// sentinel, a last rule denies running /usr/bin/true, so that a probe can tell whether a profile
// kept the rules after it from applying, as an unterminated comment would.
export function extraRules({
  closedPorts = [],
  writeDenies = [],
  profiles = [],
  variables = {},
  protectedWrites = [],
  helperFolders = [],
  sentinel = false,
}: {
  closedPorts?: readonly number[];
  writeDenies?: readonly (string | Literal)[];
  profiles?: readonly Profile[];
  variables?: Readonly<Record<string, string>>;
  protectedWrites?: readonly (string | Literal)[];
  helperFolders?: readonly string[];
  sentinel?: boolean;
}): string {
  // A rule with no filter would match everything, so the folders' rule needs one.
  const folders = [...new Set(protectedWrites.flatMap(entry => foldersAbove(typeof entry === 'string' ? entry : entry.path)))];
  return [
    ...(closedPorts.length > 0
      ? [
          "; The ports on localhost deniedLocalPorts closes, to the command's own connections. buildConfig denies them to the proxy.",
          `(deny network-outbound ${closedPorts.map(port => `(remote ip "localhost:${port}")`).join(' ')})`,
        ]
      : []),
    ...(writeDenies.length > 0 ? ["; The configuration's write denies, which hold as written: a profile may open them.", `(deny ${WRITE_OPERATIONS} ${writeDenies.map(denyFilter).join(' ')})`] : []),
    ...(profiles.length > 0
      ? [
          "; What the configuration's Seatbelt profiles may name.",
          ...Object.entries(variables).map(([name, value]) => `(define ${name} ${JSON.stringify(value)})`),
          // Each profile on lines of its own, so that a last line without a newline, a comment
          // among them, ends before what follows.
          ...profiles.flatMap(profile => [`; ${profile.path.replace(/\n/g, ' ')}`, profile.text, '']),
        ]
      : []),
    ...(protectedWrites.length > 0
      ? [
          "; The sandbox's own files stay closed to writes, whatever the profiles open.",
          `(deny ${ALL_WRITE_OPERATIONS} ${protectedWrites.map(denyFilter).join(' ')})`,
        ]
      : []),
    ...(folders.length > 0 ? ['; And the folders above them to being moved aside or replaced.', `(deny file-write-unlink file-write-create ${folders.map(dir => `(literal ${JSON.stringify(dir)})`).join(' ')})`] : []),
    ...(helperFolders.length > 0
      ? ["; And the helpers' sockets to connections.", `(deny network-outbound ${helperFolders.map(folder => `(remote unix-socket (subpath ${JSON.stringify(folder)}))`).join(' ')})`]
      : []),
    ...(sentinel ? ["; The probe's sentinel: /usr/bin/true runs only if a profile kept this rule from applying.", '(deny process-exec (literal "/usr/bin/true"))'] : []),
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

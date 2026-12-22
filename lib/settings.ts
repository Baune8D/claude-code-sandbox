// The sandbox's configuration: the sandbox blocks of Claude Code's own settings files, merged as Claude
// Code merges its settings layers, with a few keys of this sandbox's own. Nothing here reads a file:
// lib/host.ts finds and parses the layers.
//
// The layers, lowest first: the user's settings (the configuration folder's settings.json), the
// project's .claude/settings.json and .claude/settings.local.json, which count only once Claude Code
// trusts the project, and the managed settings files. Lists combine across layers; for a single value
// the highest layer that sets it wins. No configuration ships with the sandbox: what sandbox-runtime
// does of its own is the baseline, which reads everything it is not told to deny, and a configuration
// that closes no reads runs with a warning.

import { dirname, resolve } from 'node:path';
import type { SandboxSettings } from './policy.ts';
import { compareVersions, isVersion } from './version.ts';

export type Scope = 'user' | 'project' | 'local' | 'managed';

export interface Layer {
  scope: Scope;
  // The file the layer came from, for what the helper and `claude-sandbox status` report.
  source: string;
  // The file's content, parsed.
  settings: unknown;
}

// Where a relative path starts: the configuration folder for user settings, as Claude Code reads
// them, and the project for the rest. Claude Code's documentation names no start for managed
// settings; the project is used there too.
export interface Bases {
  home: string;
  configDir: string;
  project: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every(e => typeof e === 'string');
const isPort = (p: unknown) => Number.isInteger(p) && (p as number) >= 1 && (p as number) <= 65535;

const FILESYSTEM_LISTS = ['allowRead', 'allowWrite', 'denyRead', 'denyWrite'] as const;
const NETWORK_LISTS = ['allowedDomains', 'deniedDomains', 'allowUnixSockets', 'allowMachLookup'] as const;

// Why a layer's sandbox block cannot be used, or null. A layer without one is fine. Keys the sandbox
// does not read, such as Claude Code's own sandbox.enabled, are left alone. A block it cannot read
// refuses rather than being skipped: skipping one with read denies in it would open what they close.
// With version, this copy's, a file that asks for a newer one refuses before the rest of it is read,
// since what it holds may be of a kind this copy does not know.
export function layerProblem(settings: unknown, version?: string): string | null {
  if (!isObject(settings)) return 'it is not a settings object';
  const sb = settings.sandbox;
  if (sb === undefined) return null;
  if (!isObject(sb)) return 'its sandbox is not an object';
  if (sb.minimumVersion !== undefined) {
    if (!isVersion(sb.minimumVersion)) return 'its sandbox.minimumVersion is not a version such as 1.2.0';
    if (version !== undefined && compareVersions(version, sb.minimumVersion) < 0) {
      return `its sandbox.minimumVersion asks for claude-code-sandbox ${sb.minimumVersion} or newer, and ${version} is installed: run \`claude-sandbox update\` in a terminal`;
    }
  }
  for (const key of ['allowAppleEvents', 'enableWeakerNetworkIsolation', 'allowUnsandboxedCommands'] as const) {
    if (sb[key] !== undefined && typeof sb[key] !== 'boolean') return `its sandbox.${key} is not true or false`;
  }
  if (sb.excludedCommands !== undefined && !isStrings(sb.excludedCommands)) return 'its sandbox.excludedCommands is not a list of commands';
  const { filesystem, network, credentials, seatbelt } = sb;
  if (filesystem !== undefined) {
    if (!isObject(filesystem)) return 'its sandbox.filesystem is not an object';
    for (const key of FILESYSTEM_LISTS) if (filesystem[key] !== undefined && !isStrings(filesystem[key])) return `its sandbox.filesystem.${key} is not a list of paths`;
    if (filesystem.allowManagedReadPathsOnly !== undefined && typeof filesystem.allowManagedReadPathsOnly !== 'boolean') {
      return 'its sandbox.filesystem.allowManagedReadPathsOnly is not true or false';
    }
  }
  if (network !== undefined) {
    if (!isObject(network)) return 'its sandbox.network is not an object';
    for (const key of NETWORK_LISTS) if (network[key] !== undefined && !isStrings(network[key])) return `its sandbox.network.${key} is not a list`;
    for (const key of ['allowLocalBinding', 'allowManagedDomainsOnly'] as const) {
      if (network[key] !== undefined && typeof network[key] !== 'boolean') return `its sandbox.network.${key} is not true or false`;
    }
    if (network.deniedLocalPorts !== undefined && !(Array.isArray(network.deniedLocalPorts) && network.deniedLocalPorts.every(isPort))) {
      return 'its sandbox.network.deniedLocalPorts is not a list of ports';
    }
  }
  if (credentials !== undefined) {
    if (!isObject(credentials)) return 'its sandbox.credentials is not an object';
    // An entry with another mode, or none, would be neither withheld nor masked, and a name that is
    // not a variable name matches no variable, which stays visible.
    const protects = (v: Record<string, unknown>) => v.mode === 'deny' || v.mode === 'mask';
    const isVariable = (v: unknown) => isObject(v) && typeof v.name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(v.name) && protects(v);
    if (credentials.envVars !== undefined && !(Array.isArray(credentials.envVars) && credentials.envVars.every(isVariable))) {
      return 'its sandbox.credentials.envVars is not a list of variables, each with a variable name and mode deny or mask';
    }
    const isFile = (f: unknown) => isObject(f) && typeof f.path === 'string' && f.path !== '' && protects(f);
    if (credentials.files !== undefined && !(Array.isArray(credentials.files) && credentials.files.every(isFile))) {
      return 'its sandbox.credentials.files is not a list of files, each with a path and mode deny or mask';
    }
  }
  if (seatbelt !== undefined) {
    if (!isObject(seatbelt)) return 'its sandbox.seatbelt is not an object';
    // seatbelt is this sandbox's own key, so one it does not read is a mistake rather than a key of
    // Claude Code's, and its rules would be lost.
    const other = Object.keys(seatbelt).find(key => key !== 'profiles');
    if (other !== undefined) return `its sandbox.seatbelt has ${other}, which the sandbox does not read: it takes Seatbelt rules from the files sandbox.seatbelt.profiles names`;
    if (seatbelt.profiles !== undefined && !(isStrings(seatbelt.profiles) && seatbelt.profiles.every(p => p !== ''))) return 'its sandbox.seatbelt.profiles is not a list of paths';
  }
  return null;
}

// A path as Claude Code reads one in a sandbox list: / or // from the root, ~/ from the home folder,
// and anything else, ./ included, from the layer's start; a trailing / dropped. ~ stays for
// buildConfig to expand.
export function resolvePath(entry: string, scope: Scope, bases: Bases): string {
  const path = entry.startsWith('/') || entry === '~' || entry.startsWith('~/') ? entry.replace(/^\/\//, '/') : resolve(scope === 'user' ? bases.configDir : bases.project, entry);
  return path.replace(/(.)\/+$/, '$1');
}

type Sandbox = NonNullable<SandboxSettings['sandbox']>;

// Each layer's sandbox block, with its paths resolved, as the merge reads it.
function blockOf(layer: Layer, bases: Bases): Sandbox {
  const raw = (layer.settings as SandboxSettings).sandbox ?? {};
  const sb = structuredClone(raw);
  const path = (p: string) => resolvePath(p, layer.scope, bases);
  if (sb.filesystem) for (const key of FILESYSTEM_LISTS) if (sb.filesystem[key]) sb.filesystem[key] = sb.filesystem[key].map(path);
  if (sb.network?.allowUnixSockets) sb.network.allowUnixSockets = sb.network.allowUnixSockets.map(path);
  if (sb.credentials?.files) for (const file of sb.credentials.files) file.path = path(file.path);
  if (sb.seatbelt?.profiles) sb.seatbelt.profiles = sb.seatbelt.profiles.map(path);
  return sb;
}

const unique = <T>(items: readonly T[]): T[] => {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

// The layers, lowest first, merged into one configuration, its paths resolved, as Claude Code merges
// its settings layers, with Claude Code's limits on scopes:
// - allowAppleEvents counts from user and managed settings only;
// - allowManagedDomainsOnly, allowManagedReadPathsOnly and allowUnsandboxedCommands count from
//   managed settings only;
// - with managed allowManagedDomainsOnly, only managed settings' allowedDomains count; with managed
//   allowManagedReadPathsOnly, only their allowRead;
// - with either managed allowManagedDomainsOnly or allowUnsandboxedCommands set to false, the
//   project's settings cannot loosen the sandbox: their excludedCommands, allowedDomains,
//   allowUnixSockets, allowMachLookup, allowRead, allowWrite, Seatbelt profiles, and true for
//   allowLocalBinding and enableWeakerNetworkIsolation, are left out. Their denies still count.
export function mergeLayers(layers: readonly Layer[], bases: Bases): SandboxSettings {
  const managed = layers.filter(l => l.scope === 'managed').map(l => blockOf(l, bases));
  const lastManaged = <T>(get: (sb: Sandbox) => T | undefined): T | undefined => managed.map(get).filter(v => v !== undefined).at(-1);
  const domainsLocked = lastManaged(sb => sb.network?.allowManagedDomainsOnly) === true;
  const readsLocked = lastManaged(sb => sb.filesystem?.allowManagedReadPathsOnly) === true;
  const repositoryLimited = domainsLocked || lastManaged(sb => sb.allowUnsandboxedCommands) === false;

  const merged: Sandbox = {};
  const fs: NonNullable<Sandbox['filesystem']> = {};
  const net: NonNullable<Sandbox['network']> = {};
  const lists = {
    excludedCommands: [] as string[],
    envVars: [] as NonNullable<NonNullable<Sandbox['credentials']>['envVars']>,
    files: [] as NonNullable<NonNullable<Sandbox['credentials']>['files']>,
    profiles: [] as string[],
    deniedLocalPorts: [] as number[],
  };
  const fsLists = Object.fromEntries(FILESYSTEM_LISTS.map(key => [key, [] as string[]])) as Record<(typeof FILESYSTEM_LISTS)[number], string[]>;
  const netLists = Object.fromEntries(NETWORK_LISTS.map(key => [key, [] as string[]])) as Record<(typeof NETWORK_LISTS)[number], string[]>;

  for (const layer of layers) {
    const sb = blockOf(layer, bases);
    const repository = layer.scope === 'project' || layer.scope === 'local';
    const opens = !(repository && repositoryLimited);
    if (opens) lists.excludedCommands.push(...(sb.excludedCommands ?? []));
    lists.envVars.push(...(sb.credentials?.envVars ?? []));
    lists.files.push(...(sb.credentials?.files ?? []));
    if (opens) lists.profiles.push(...(sb.seatbelt?.profiles ?? []));
    lists.deniedLocalPorts.push(...(sb.network?.deniedLocalPorts ?? []));
    for (const key of FILESYSTEM_LISTS) {
      const entries = sb.filesystem?.[key] ?? [];
      if (key === 'allowRead' && readsLocked && layer.scope !== 'managed') continue;
      if ((key === 'allowRead' || key === 'allowWrite') && !opens) continue;
      fsLists[key].push(...entries);
    }
    for (const key of NETWORK_LISTS) {
      const entries = sb.network?.[key] ?? [];
      if (key === 'allowedDomains' && domainsLocked && layer.scope !== 'managed') continue;
      if (key !== 'deniedDomains' && !opens) continue;
      netLists[key].push(...entries);
    }
    // Single values: the highest layer that sets one wins, within what its scope may set.
    if (sb.allowAppleEvents !== undefined && (layer.scope === 'user' || layer.scope === 'managed')) merged.allowAppleEvents = sb.allowAppleEvents;
    if (sb.enableWeakerNetworkIsolation !== undefined && (opens || !sb.enableWeakerNetworkIsolation)) merged.enableWeakerNetworkIsolation = sb.enableWeakerNetworkIsolation;
    if (sb.network?.allowLocalBinding !== undefined && (opens || !sb.network.allowLocalBinding)) net.allowLocalBinding = sb.network.allowLocalBinding;
  }

  for (const key of FILESYSTEM_LISTS) if (fsLists[key].length > 0) fs[key] = unique(fsLists[key]);
  for (const key of NETWORK_LISTS) if (netLists[key].length > 0) net[key] = unique(netLists[key]);
  if (lists.deniedLocalPorts.length > 0) net.deniedLocalPorts = unique(lists.deniedLocalPorts);
  if (Object.keys(fs).length > 0) merged.filesystem = fs;
  if (Object.keys(net).length > 0) merged.network = net;
  if (lists.excludedCommands.length > 0) merged.excludedCommands = unique(lists.excludedCommands);
  if (lists.envVars.length > 0 || lists.files.length > 0) {
    merged.credentials = {
      ...(lists.envVars.length > 0 ? { envVars: unique(lists.envVars) } : {}),
      ...(lists.files.length > 0 ? { files: unique(lists.files) } : {}),
    };
  }
  if (lists.profiles.length > 0) merged.seatbelt = { profiles: unique(lists.profiles) };
  return { sandbox: merged };
}

// Whether Claude Code trusts the project, as its own record has it: projects[<path>].hasTrustDialogAccepted
// in the configuration folder's .claude.json, where <path> is the repository's root, or, outside a
// repository, the folder or one above it. A project's settings count only once it is trusted, so that
// the developer has seen Claude Code's trust dialog for it, and a repository Claude clones cannot
// configure the sandbox. claude -p shows no dialog and records no trust, though it applied a
// project's settings without a record in a session started at the repository's root (measured on
// Claude Code 2.1.353).
export function trustedBy(claudeJson: unknown, project: string, toplevel: string | null): boolean {
  const projects = isObject(claudeJson) && isObject(claudeJson.projects) ? claudeJson.projects : {};
  const accepted = (path: string) => {
    const entry = projects[path];
    return isObject(entry) && entry.hasTrustDialogAccepted === true;
  };
  if (toplevel !== null) return accepted(toplevel);
  for (let dir = project; ; dir = dirname(dir)) {
    if (accepted(dir)) return true;
    if (dir === '/' || dir === dirname(dir)) return false;
  }
}

// A warning for a configuration without a denyRead entry, or null. sandbox-runtime reads everything it
// is not told to deny, so commands can then read every file the account can. That is a configuration
// all the same, such as one that only limits the network, so the sandbox runs it and says so.
export function openReadsWarning(merged: SandboxSettings): string | null {
  if ((merged.sandbox?.filesystem?.denyRead ?? []).length > 0) return null;
  const closed = (merged.sandbox?.credentials?.files ?? []).length > 0;
  return `the configuration has no denyRead, so sandboxed commands can read every file this account can read, ${closed ? 'apart from the credential files it names' : 'credentials included'}`;
}

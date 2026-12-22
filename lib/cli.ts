// claude-sandbox, the command for the user:
//
//     claude-sandbox enable [folder]     switch the sandbox on for the folder's project
//     claude-sandbox disable [folder]    switch it off again
//     claude-sandbox status [folder]     what the sandbox reads for the project, and why it refuses
//     claude-sandbox update [ref]        install the newest release over this copy, or the ref named
//     claude-sandbox activation <root>   the settings that switch it on, for install.sh
//
// enable writes the activation into the project's .claude/settings.local.json, which is the user's
// own and gitignored, so the settings name this copy by its absolute path. The sandbox then closes
// that file, and the project's settings.json, to sandboxed commands and Claude's file tools, so only
// the user changes them, from outside the sandbox.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { claudeJsonFile, configDir, gitToplevel, readSettings, real, userSettingsFile } from './host.ts';
import { INSTALLED, ROOT } from './install.ts';
import { trustedBy } from './settings.ts';
import { VERSION, compareVersions, newestRelease } from './version.ts';


type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

// The Claude Code settings that switch the sandbox on for the copy at root: the prefix, Claude Code's
// own sandbox off, the hooks, the ask rules that keep both ways out of the sandbox behind a prompt,
// and an Edit deny on the copy, should the file check be missing. disableAllHooks is false so that,
// from a level above a repository's settings, a repository's true cannot switch the hooks off. The
// guard's and the file check's hooks are in exec form, so that they run without the prefix and can
// report one that is broken. A permission rule names an absolute path with a leading //.
export function activation(root: string): Json {
  const hook = (command: string, args: string[]) => ({ type: 'command', command: join(root, command), args });
  const guard = (mode: string) => hook('bin/claude-sandbox-guard', [mode]);
  return {
    env: { CLAUDE_CODE_SHELL_PREFIX: join(root, 'bin/claude-sandbox-prefix') },
    permissions: { ask: ['Bash(dangerouslyDisableSandbox:true)', 'Bash(nosandbox *)'], deny: [`Edit(/${root}/**)`] },
    sandbox: { enabled: false },
    disableAllHooks: false,
    hooks: {
      SessionStart: [{ hooks: [{ type: 'command', command: join(root, 'hooks/session-context.sh') }] }],
      UserPromptSubmit: [{ hooks: [guard('prompt')] }],
      PreToolUse: [
        { matcher: 'Bash|Monitor', hooks: [guard('pre-tool')] },
        { matcher: 'Read|Edit|MultiEdit|Write|NotebookEdit|Grep|Glob', hooks: [hook('bin/claude-sandbox-file-check', [])] },
      ],
      PostToolUse: [{ matcher: 'Bash|Monitor', hooks: [guard('post-tool')] }],
      PostToolUseFailure: [{ matcher: 'Bash|Monitor', hooks: [guard('post-tool')] }],
    },
  };
}

const projectOfFolder = (folder: string): string => gitToplevel(folder) ?? real(folder);
const localFile = (project: string) => join(project, '.claude', 'settings.local.json');

function readJson(file: string): Json {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed)) throw new Error(`${file} is not a settings object`);
  return parsed;
}

function writeJson(file: string, value: Json): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, file);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
// The object without the keys keep turns down.
const kept = (object: Json, keep: (key: string, value: unknown) => boolean): Json => Object.fromEntries(Object.entries(object).filter(([key, value]) => keep(key, value)));

// The activation added to the settings, as Claude Code merges settings: lists and hook entries
// joined, each once, and the rest set.
function withActivation(settings: Json, add: Json): Json {
  const out = structuredClone(settings);
  out.env = { ...(isObject(out.env) ? out.env : {}), ...(add.env as Json) };
  const permissions = isObject(out.permissions) ? out.permissions : {};
  for (const key of ['ask', 'deny'] as const) {
    const have = Array.isArray(permissions[key]) ? (permissions[key] as unknown[]) : [];
    permissions[key] = [...have, ...((add.permissions as Json)[key] as unknown[]).filter(rule => !have.some(h => same(h, rule)))];
  }
  out.permissions = permissions;
  out.sandbox = { ...(isObject(out.sandbox) ? out.sandbox : {}), enabled: false };
  out.disableAllHooks = false;
  const hooks = isObject(out.hooks) ? out.hooks : {};
  for (const [event, entries] of Object.entries(add.hooks as Json)) {
    const have = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    hooks[event] = [...have, ...(entries as unknown[]).filter(entry => !have.some(h => same(h, entry)))];
  }
  out.hooks = hooks;
  return out;
}

// The settings without what withActivation added.
function withoutActivation(settings: Json, added: Json): Json {
  const out = structuredClone(settings);
  if (isObject(out.env)) {
    const ours = [...Object.keys(added.env as Json), 'CC_SANDBOX_PROJECT'];
    out.env = kept(out.env, key => !ours.includes(key));
    if (Object.keys(out.env as Json).length === 0) delete out.env;
  }
  if (isObject(out.permissions)) {
    for (const key of ['ask', 'deny'] as const) {
      const rules = out.permissions[key];
      if (Array.isArray(rules)) out.permissions[key] = rules.filter(rule => !((added.permissions as Json)[key] as unknown[]).some(a => same(a, rule)));
    }
    out.permissions = kept(out.permissions, (_key, value) => !(Array.isArray(value) && value.length === 0));
    if (Object.keys(out.permissions as Json).length === 0) delete out.permissions;
  }
  if (isObject(out.sandbox)) {
    delete out.sandbox.enabled;
    if (Object.keys(out.sandbox).length === 0) delete out.sandbox;
  }
  if (out.disableAllHooks === false) delete out.disableAllHooks;
  if (isObject(out.hooks)) {
    for (const [event, entries] of Object.entries(added.hooks as Json)) {
      const have = out.hooks[event];
      if (!Array.isArray(have)) continue;
      out.hooks[event] = have.filter(entry => !(entries as unknown[]).some(e => same(e, entry)));
    }
    out.hooks = kept(out.hooks, (_key, value) => !(Array.isArray(value) && value.length === 0));
    if (Object.keys(out.hooks as Json).length === 0) delete out.hooks;
  }
  return out;
}

const home = homedir();
const short = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

function enable(folder: string): void {
  const project = projectOfFolder(folder);
  const file = localFile(project);
  const add = activation(ROOT);
  (add.env as Json).CC_SANDBOX_PROJECT = project;
  writeJson(file, withActivation(readJson(file), add));
  console.log(`Switched the sandbox on for ${short(project)}, in ${short(file)}.`);
  const effective = readSettings(configDir(), project);
  if (effective.problem) console.log(`It refuses commands until this is fixed: ${effective.problem}.`);
  for (const warning of effective.warnings) console.log(`Warning: ${warning}.`);
  console.log('`claude-sandbox status` shows what it reads. A session started before this one keeps running without it.');
}

function disable(folder: string): void {
  const project = projectOfFolder(folder);
  const file = localFile(project);
  const add = activation(ROOT);
  writeJson(file, withoutActivation(readJson(file), add));
  console.log(`Switched the sandbox off for ${short(project)}, in ${short(file)}.`);
}

function status(folder: string): void {
  const dir = configDir();
  const project = projectOfFolder(folder);
  let trusted = false;
  try {
    trusted = trustedBy(JSON.parse(readFileSync(claudeJsonFile(dir), 'utf8')), project, gitToplevel(project));
  } catch {
    // No record of trust.
  }
  // A settings file names the prefix by whichever spelling of its path it was given.
  const prefix = real(join(ROOT, 'bin/claude-sandbox-prefix'));
  const switchedOn = [userSettingsFile(dir), join(project, '.claude', 'settings.json'), localFile(project)].filter(file => {
    try {
      const env = readJson(file).env;
      return isObject(env) && typeof env.CLAUDE_CODE_SHELL_PREFIX === 'string' && real(env.CLAUDE_CODE_SHELL_PREFIX) === prefix;
    } catch {
      return false;
    }
  });
  const effective = readSettings(dir, project);
  const sb = effective.settings.sandbox ?? {};
  const line = (label: string, value: string) => console.log(`${`${label}:`.padEnd(19)}${value}`);
  const list = (label: string, values: readonly unknown[] | undefined) => line(label, values && values.length > 0 ? values.map(v => (typeof v === 'string' ? short(v) : JSON.stringify(v))).join(', ') : '(none)');
  line('version', `${VERSION}, in ${short(ROOT)}`);
  line('project', short(project));
  line('config folder', `${short(dir)} (read but for .claude.json, backups and ide; jobs written)`);
  line('trusted', trusted ? 'yes' : 'no, so the project\'s .claude settings do not count');
  line('switched on in', switchedOn.length > 0 ? switchedOn.map(short).join(', ') : '(none found; a --settings file or managed settings may still switch it on)');
  line('read from', effective.sources.length > 0 ? effective.sources.map(s => `${short(s.file)} (${s.scope})`).join(', ') : '(no settings)');
  line('refuses commands', effective.problem ?? 'no');
  line('warnings', effective.warnings.length > 0 ? effective.warnings.join('; ') : '(none)');
  list('denyRead', sb.filesystem?.denyRead);
  list('project folders', effective.folders);
  list('allowRead', sb.filesystem?.allowRead);
  list('allowWrite', sb.filesystem?.allowWrite);
  list('denyWrite', sb.filesystem?.denyWrite);
  list('credential files', sb.credentials?.files?.map(f => f.path));
  list('allowedDomains', sb.network?.allowedDomains);
  list('deniedDomains', sb.network?.deniedDomains);
  list('allowUnixSockets', sb.network?.allowUnixSockets);
  list('allowMachLookup', sb.network?.allowMachLookup);
  list('deniedLocalPorts', sb.network?.deniedLocalPorts);
  list('excludedCommands', sb.excludedCommands);
  list('seatbelt profiles', effective.profiles.map(profile => profile.path));
}

// The installer of this copy, given the copy's own folder: with no ref it finds the newest release and
// hands over to that release's own installer. It is read whole before it runs, since it replaces the
// folder it lies in.
function update(ref: string | undefined): void {
  if (process.env.SANDBOX_RUNTIME) throw new Error('no sandboxed command may write the sandbox itself: run this in a terminal, or as `! nosandbox claude-sandbox update` in Claude Code');
  if (!INSTALLED) throw new Error(`${short(ROOT)} is a checkout, not an installed copy: update it with git`);
  if (ref === undefined) {
    const newest = newestRelease(process.env.CC_SANDBOX_INSTALL_CURL || '/usr/bin/curl');
    if (newest !== null && compareVersions(newest, VERSION) <= 0) {
      console.log(`claude-code-sandbox ${VERSION} is installed, and the newest release is ${newest}: nothing to update.`);
      return;
    }
  }
  const script = readFileSync(join(ROOT, 'install.sh'), 'utf8');
  const run = spawnSync('/bin/sh', ['-c', script, 'install.sh', ...(ref === undefined ? [] : [ref])], { stdio: 'inherit', env: { ...process.env, CC_SANDBOX_INSTALL_DIR: ROOT } });
  if (run.error) throw run.error;
  process.exitCode = run.status ?? 1;
}

const [command, argument] = process.argv.slice(2);
try {
  if (command === 'activation' && argument) console.log(JSON.stringify(activation(resolve(argument)), null, 2));
  else if (command === 'enable') enable(resolve(argument ?? '.'));
  else if (command === 'disable') disable(resolve(argument ?? '.'));
  else if (command === 'status') status(resolve(argument ?? '.'));
  else if (command === 'update') update(argument);
  else {
    console.error('usage: claude-sandbox enable [folder] | disable [folder] | status [folder] | update [ref]');
    process.exit(2);
  }
} catch (e) {
  console.error(`claude-sandbox: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}

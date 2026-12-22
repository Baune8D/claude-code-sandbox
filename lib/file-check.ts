// The check behind bin/claude-sandbox-file-check, a PreToolUse hook on Claude's file tools. It reads the
// hook's input on stdin, exits 0 when the call may go ahead, and exits 2 with the reason on stderr
// when it may not or the check cannot be made:
//
//     node file-check.ts <helper folder>
//
// Claude's file tools may read and write what a sandboxed command may, as the sandbox's configuration
// draws it, wherever the session started. Each names one absolute path, which is checked as it is given:
// nothing is expanded, joined or parsed. Grep and Glob are checked by the folder they search, the
// session's when they name none, which must be readable with nothing closed below it, and their
// patterns are not looked at. Writes may also go to Claude Code's own folders, which commands only
// read.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  SCRATCH_FOLDER,
  closedSettings,
  configDir,
  gitToplevel,
  linkedIntoDefault,
  message,
  projectOf,
  projectSettingsFiles,
  protectedPaths,
  readSettings,
  resolvedDenyWithCase,
  resolvedTargetWithCase,
  resolvedWithCase,
} from './host.ts';
import { buildConfig, readRefusal, searchRefusal, writeRefusal } from './policy.ts';

const HOME = homedir();
// The session's Claude Code configuration folder, which the hook gets in its environment.
const CONFIG_DIR = configDir();

function refuse(reason: string, instead: string): never {
  process.stderr.write(`${reason}. ${instead}\n`);
  process.exit(2);
}

// Claude Code's own folders, which commands only read: the plans, and auto memory, where a
// repository's worktrees and subfolders share one memory folder that is not the one beside the
// session's transcript and that nothing in the hook's input names, so every project's is open. And
// the developer's own setup, which they edit with Claude: the user CLAUDE.md, skills, agents and
// commands. Claude Code's settings are not among them: the sandbox closes them to writes.
const OWN_FOLDERS = [
  join(CONFIG_DIR, 'plans'),
  join(CONFIG_DIR, 'projects', '*', 'memory'),
  join(CONFIG_DIR, 'CLAUDE.md'),
  join(CONFIG_DIR, 'skills'),
  join(CONFIG_DIR, 'agents'),
  join(CONFIG_DIR, 'commands'),
];

// The tools the check is for, whether each reads, searches or writes, and the field that names its
// path. A search without one searches the session's folder. Another tool the hook's matcher
// reaches, such as an MCP server's, is let through unchecked.
interface Tool {
  access: 'read' | 'search' | 'write';
  field: 'file_path' | 'notebook_path' | 'path';
}
const TOOLS: Record<string, Tool> = {
  Read: { access: 'read', field: 'file_path' },
  Grep: { access: 'search', field: 'path' },
  Glob: { access: 'search', field: 'path' },
  Edit: { access: 'write', field: 'file_path' },
  // The legacy form of Edit, which a Claude Code version may still offer.
  MultiEdit: { access: 'write', field: 'file_path' },
  Write: { access: 'write', field: 'file_path' },
  NotebookEdit: { access: 'write', field: 'notebook_path' },
};

const unchecked = 'Claude Code does not make the call until the check works, so tell the developer.';
// What Claude can do instead. The way out of the sandbox it names is the one the session hook names
// for Bash, which asks the developer first; nosandbox is the developer's own and is not offered.
const instead =
  'Use a file in a folder the sandbox opens, such as a checkout in one of the folders code lives in. Otherwise ask the developer to paste the file in, copy it into such a folder or make the change, or, when the task needs it, use a Bash command with dangerouslyDisableSandbox, which asks the developer first.';
try {
  const input = JSON.parse(readFileSync(0, 'utf8')) as { cwd?: unknown; tool_name?: unknown; tool_input?: Record<string, unknown> };
  const tool = typeof input.tool_name === 'string' ? TOOLS[input.tool_name] : undefined;
  if (!tool) process.exit(0);
  const path = input.tool_input?.[tool.field] ?? (tool.access === 'search' ? input.cwd : undefined);
  if (typeof path !== 'string') refuse('The sandbox could not check this call: it names no file or folder', unchecked);
  // The session's project, as the helper's is: the folder the hook runs for, or what the activation
  // names. Its configuration decides, and so does the closing of its settings files.
  const cwd = typeof input.cwd === 'string' ? input.cwd : process.cwd();
  const project = projectOf(cwd);
  const effective = readSettings(CONFIG_DIR, project);
  if (effective.problem) refuse(`The sandbox's configuration for ${project} cannot be used, so Claude's file tools are refused as its commands are: ${effective.problem}`, unchecked);
  const toplevel = gitToplevel(cwd);
  const closeWrites = [...new Set([...closedSettings(project), ...(toplevel ? projectSettingsFiles(toplevel) : []), ...effective.profiles.map(p => p.path)])];
  // What a command may reach does not depend on the folder it starts in, so the configuration is
  // built for one no one can write, as the helper's is for the session.
  const built = buildConfig(effective.settings, {
    cwd: '/var/empty',
    home: HOME,
    helperFolder: process.argv[2],
    protect: protectedPaths(),
    closeWrites,
    configDir: CONFIG_DIR,
    scratch: SCRATCH_FOLDER,
    linked: linkedIntoDefault(CONFIG_DIR),
    folders: effective.folders,
  });
  // Entries and the path with their folders' own letter case. The path and a deny follow every
  // link in them, and an allow every link but one to a folder above it, which would widen it.
  const check = { home: HOME, resolve: resolvedWithCase, resolveDeny: resolvedDenyWithCase, resolveTarget: resolvedTargetWithCase };
  const reason =
    tool.access === 'read'
      ? readRefusal(built, path, check)
      : tool.access === 'search'
        ? searchRefusal(built, path, check)
        : writeRefusal(built, path, { ...check, ownFolders: OWN_FOLDERS });
  const verb = tool.access === 'write' ? 'write' : 'read';
  if (reason) refuse(`The sandbox keeps Claude's file tools to what sandboxed commands may ${verb}, and ${reason}`, instead);
} catch (e) {
  refuse(`The sandbox could not check this call: ${message(e)}`, unchecked);
}

// The sandbox helper: a long-lived process that claude-sandbox-prefix asks, over a unix socket, how
// to run each Bash-tool call.
//
//     node daemon.ts <socket>            serve on the socket
//     node daemon.ts --spawn <socket>    start one in the background unless one answers, and wait
//
// It sets sandbox-runtime and its filtering proxy up once, from the sandbox's policy, and answers
// POST /wrap with the fields of its reply, each ended by a NUL byte. A helper serves one Claude Code
// configuration folder, the CLAUDE_CONFIG_DIR of the call that started it, whose settings add to the
// policy: the prefix keeps a socket for each folder, and a request that names another folder is
// refused.
//
// POST /check answers the guard's hooks: `ok` when a call in the request's cwd would be wrapped,
// or the same `refused` or `restart` reply /wrap would give. A check for a tool call registers it,
// and notes whether the model sent it with dangerouslyDisableSandbox, which gives the session a
// pass out of the sandbox for that command text, see Passes in decide.ts. POST /seen tells the
// guard, after the call, whether a /wrap from that session came since: `seen`, `pending`, or
// `unknown` for a call this helper never registered.
//
//     sandboxed <argv…>      run argv: sandbox-runtime's sandbox-exec call, with this sandbox's rules
//     unsandboxed <argv…>    run argv: the call itself, which a pass, an exclusion or
//                            nosandbox takes out of the sandbox
//     refused <message>      run nothing
//     restart                run nothing; the helper's code or the policy's network settings
//                            changed, so it exits and the prefix starts a new one
//
// The helper runs no command itself. The proxy lives as long as the helper, so a process a
// command leaves running keeps its network after the command ends.

import { SandboxManager } from '@anthropic-ai/sandbox-runtime';
import { spawnSync } from 'node:child_process';
import { lookup } from 'node:dns';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMAND_TEXT_VAR, commandText } from './command-text.ts';
import { answers, startDetached } from './daemon-process.ts';
import { Passes, decide } from './decide.ts';
import { configDir, gitRepository, linkedIntoDefault, message, protectedPaths, readPolicy, real, resolved, userSettingsFile } from './host.ts';
import {
  type GitRepository,
  type SandboxSettings,
  buildConfig,
  configDirOf,
  exclusionPatterns,
  extraRules,
  injectRules,
  projectSettingsFiles,
  socketProblem,
} from './policy.ts';

const SELF = fileURLToPath(import.meta.url);
const HERE = dirname(SELF);
const HOME = homedir();
const EXTRA_RULES = join(HERE, '..', 'policy', 'extra-rules.sb');

interface WrapRequest {
  command: string;
  cwd: string;
  shell: string;
  commandText: string | null;
  sessionId?: string | null;
  configDir?: string | null;
}

if (process.argv[2] === '--spawn') {
  const socket = process.argv[3];
  if (!socket) process.exit(2);
  // The proxy's DNS lookups run on libuv's pool of threads, 4 unless this is set, at most half of
  // them at once: see The helper in the README. An empty value would be read as 1.
  process.env.UV_THREADPOOL_SIZE ||= '64';
  process.exit((await startDetached(SELF, socket)) ? 0 : 1);
}

const SOCKET: string = process.argv[2] ?? '';
const HELPER_FOLDER = dirname(SOCKET);
const CONFIG_DIR = configDir();
// The TMPDIR sandbox-runtime gives commands, which it leaves to its caller to create, as Claude
// Code does for its own sandbox. Outside /private/tmp/claude-<uid>, whose sessions' tasks folders
// are closed, so a temporary folder named tasks is not.
const TMP_DIR = `/private/tmp/cc-sandbox-${process.getuid?.() ?? 0}`;
if (!SOCKET) {
  process.stderr.write('usage: daemon.ts <socket> | daemon.ts --spawn <socket>\n');
  process.exit(2);
}

function log(entry: Record<string, unknown>): void {
  const file = process.env.CC_SANDBOX_LOG;
  if (!file) return;
  try {
    appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, ...entry }) + '\n');
  } catch {
    // A log that cannot be written must not stop the command.
  }
}

// A settings layer other than the policy. One that is missing or cannot be parsed adds no
// exclusions, so the call it would have excluded stays in the sandbox.
function readSettingsLayer(file: string): SandboxSettings | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SandboxSettings;
  } catch {
    return null;
  }
}

// The excludedCommands of the policy, the user's settings and the project's, each file read once
// even when a subproject reaches it through a link.
function exclusions(policy: SandboxSettings, cwd: string, git: GitRepository | null): string[] {
  const files = [userSettingsFile(CONFIG_DIR), ...projectSettingsFiles(cwd, git)].flatMap(f => {
    try {
      return [realpathSync(f)];
    } catch {
      return [];
    }
  });
  return exclusionPatterns([policy, ...[...new Set(files)].map(readSettingsLayer)]);
}

// sandbox-runtime is set up once from a configuration for a folder no one can write, since every
// filesystem field a call leaves unset falls back to it. Each call sets its own filesystem fields.
function sessionConfig(policy: SandboxSettings) {
  return buildConfig(policy, { cwd: '/var/empty', home: HOME, helperFolder: HELPER_FOLDER, tmpDir: TMP_DIR, protect: protectedPaths(), configDir: CONFIG_DIR, linked: linkedIntoDefault(CONFIG_DIR) }).config;
}

// What the helper set sandbox-runtime up with apart from the filesystem, which each call sets
// itself. A change to any of it needs a new helper.
function sessionKey(policy: SandboxSettings): string {
  const { filesystem, ...rest } = sessionConfig(policy);
  return JSON.stringify(rest);
}

// The helper's own code and rules. A change to any of it needs a new helper, and so does a folder
// that is gone for the moment an update swaps the installed copy.
function codeStamp(): string {
  let code: string[];
  try {
    code = readdirSync(HERE).filter(f => f.endsWith('.ts')).map(f => join(HERE, f));
  } catch {
    return `${HERE}:missing`;
  }
  const files = [...code, EXTRA_RULES, join(HERE, '..', 'package-lock.json'), join(HERE, '..', 'INSTALLED')];
  return files
    .map(f => {
      try {
        return `${f}:${statSync(f).mtimeMs}`;
      } catch {
        return `${f}:missing`;
      }
    })
    .join('|');
}

interface CheckRequest {
  cwd: string;
  shell: string;
  configDir?: string | null;
  // command is the call's command as the hook got it, and null from a guard from before passes.
  call?: { sessionId: string; toolUseId: string; command: string | null; unsandboxed: boolean };
}

function parseCheck(body: string): CheckRequest {
  const r = JSON.parse(body) as Partial<CheckRequest> & { sessionId?: unknown; toolUseId?: unknown; command?: unknown; unsandboxed?: unknown };
  if (typeof r.shell !== 'string' || typeof r.cwd !== 'string' || !isAbsolute(r.cwd)) throw new Error('the check needs a shell and an absolute cwd');
  const { sessionId, toolUseId, command } = r;
  const call =
    typeof sessionId === 'string' && typeof toolUseId === 'string'
      ? { sessionId, toolUseId, command: typeof command === 'string' ? command : null, unsandboxed: r.unsandboxed === true }
      : undefined;
  return { cwd: r.cwd, shell: r.shell, configDir: typeof r.configDir === 'string' ? r.configDir : null, call };
}

// The tool calls the guard let through, by tool_use_id, and when each session's last /wrap came. A
// call counts as seen when its session reached /wrap after it was registered. The prefix cannot name
// the call: Claude Code gives a Bash call the session's id but not the tool_use_id, and the command
// text is no help either, since Claude Code rewrites some commands before it runs them. A call that
// another hook or a permission rule stopped after the check never asks, so it takes nothing from
// the calls that ran. Both expire.
const registrations = new Map<string, { sessionId: string; at: number }>();
const lastWrap = new Map<string, number>();
const REGISTRATION_LIFETIME_MS = 60 * 60 * 1000;
// A pass waits while Claude Code asks the developer, so it lasts as long as a registration.
const passes = new Passes(REGISTRATION_LIFETIME_MS);

function register(call: NonNullable<CheckRequest['call']>): void {
  const now = Date.now();
  for (const [id, r] of registrations) if (now - r.at > REGISTRATION_LIFETIME_MS) registrations.delete(id);
  for (const [session, at] of lastWrap) if (now - at > REGISTRATION_LIFETIME_MS) lastWrap.delete(session);
  registrations.set(call.toolUseId, { sessionId: call.sessionId, at: now });
}

function seen(body: string): string[] {
  const r = JSON.parse(body) as { toolUseId?: unknown };
  if (typeof r.toolUseId !== 'string') throw new Error('the request needs a toolUseId');
  const reg = registrations.get(r.toolUseId);
  const answer = reg ? ((lastWrap.get(reg.sessionId) ?? -1) >= reg.at ? 'seen' : 'pending') : 'unknown';
  log({ mode: 'seen', toolUseId: r.toolUseId, answer });
  return [answer];
}

function parseRequest(body: string): WrapRequest {
  const r = JSON.parse(body) as Partial<WrapRequest>;
  if (typeof r.command !== 'string' || typeof r.shell !== 'string' || typeof r.cwd !== 'string' || !isAbsolute(r.cwd)) {
    throw new Error('the request needs command, shell and an absolute cwd');
  }
  if (r.commandText !== null && typeof r.commandText !== 'string') throw new Error('commandText must be a string or null');
  const sessionId = typeof r.sessionId === 'string' && r.sessionId !== '' ? r.sessionId : null;
  return { command: r.command, cwd: r.cwd, shell: r.shell, commandText: r.commandText, sessionId, configDir: typeof r.configDir === 'string' ? r.configDir : null };
}

// sandbox-runtime reads the working directory when it writes a profile, so sandboxed calls are
// wrapped one at a time, each after a chdir to its own directory.
let queue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

let SESSION = '';
let STAMP = '';
// Why the helper could not set the sandbox up, if it could not. It then refuses every call with
// the reason, and restarts once a policy that was the reason can be used.
let STARTUP_PROBLEM: { message: string; fromPolicy: boolean; at: number } | null = null;

// A dry run of /wrap, which fails whenever a real call in that cwd would be refused.
async function check(req: CheckRequest): Promise<string[]> {
  const reply = await wrap({ command: 'true', cwd: req.cwd, shell: req.shell, commandText: null, configDir: req.configDir ?? null }, { dryRun: true });
  if (reply[0] !== 'sandboxed' && reply[0] !== 'unsandboxed') return reply;
  if (req.call) {
    register(req.call);
    if (req.call.command !== null) {
      passes.note(req.call.sessionId, req.call.command, req.call.unsandboxed);
      if (req.call.unsandboxed) log({ mode: 'pass', sessionId: req.call.sessionId, toolUseId: req.call.toolUseId, text: req.call.command.slice(0, 200) });
    }
  }
  return ['ok'];
}

async function wrap(req: WrapRequest, { dryRun = false } = {}): Promise<string[]> {
  if (codeStamp() !== STAMP) return ['restart'];
  if (STARTUP_PROBLEM !== null) {
    // Another fault, such as a file where the temporary folder belongs, may be repaired: after a
    // while the next call starts a new helper, which tries again.
    if (!STARTUP_PROBLEM.fromPolicy) {
      if (Date.now() - STARTUP_PROBLEM.at > 10_000) return ['restart'];
      return ['refused', `the sandbox could not be set up: ${STARTUP_PROBLEM.message}`];
    }
    readPolicy(CONFIG_DIR);
    return ['restart'];
  }
  // A call from another configuration folder would get this folder's settings.
  if (req.configDir && configDirOf(req.configDir, HOME) !== CONFIG_DIR) {
    return ['refused', `this sandbox helper serves the Claude Code configuration folder ${CONFIG_DIR}, and the call came from ${req.configDir}`];
  }
  const policy = readPolicy(CONFIG_DIR);
  if (sessionKey(policy) !== SESSION) return ['restart'];
  const unsafe = socketProblem(SOCKET, sessionConfig(policy), HOME, real);
  if (unsafe) return ['refused', `the sandbox helper's socket is not private: ${unsafe}`];
  const git = gitRepository(req.cwd);
  const text = commandText(req.command, req.commandText === null ? {} : { [COMMAND_TEXT_VAR]: req.commandText });
  // A dry run always builds the sandboxed call, so that no exclusion or pass can stand in for the
  // profile, and uses up no pass.
  const decision = dryRun
    ? ({ mode: 'sandboxed', text } as const)
    : decide(text, exclusions(policy, req.cwd, git), passes.take(req.sessionId ?? null, text));
  if (!dryRun && req.sessionId) lastWrap.set(req.sessionId, Date.now());
  if (decision.mode === 'unsandboxed') {
    if (!dryRun) log({ mode: 'unsandboxed', reason: decision.reason, sessionId: req.sessionId ?? null, cwd: req.cwd, text: decision.text.slice(0, 200) });
    return ['unsandboxed', req.shell, '-c', req.command];
  }
  return oneAtATime(async () => {
    process.chdir(req.cwd);
    const protect = protectedPaths();
    const { config, openRoots, policyWriteDenies, closedPorts } = buildConfig(policy, { cwd: req.cwd, home: HOME, helperFolder: HELPER_FOLDER, tmpDir: TMP_DIR, protect, configDir: CONFIG_DIR, linked: linkedIntoDefault(CONFIG_DIR), real });
    const { argv } = await SandboxManager.wrapWithSandboxArgv(req.command, req.shell, { filesystem: config.filesystem });
    const last = argv.length - 1;
    // sandbox-runtime names paths with links resolved, /private/var for /var among them.
    const roots = [...new Set([...openRoots, ...openRoots.map(real)])];
    const wrapped = last >= 1 ? injectRules(argv[last] ?? '', extraRules(roots, readFileSync(EXTRA_RULES, 'utf8'), [...new Set([...policyWriteDenies, ...policyWriteDenies.map(resolved)]), ...[HELPER_FOLDER, ...protect, ...protect.map(resolved)].map(path => ({ path, literal: true as const }))], closedPorts)) : null;
    if (wrapped === null) return ['refused', "could not add the sandbox's own rules to its profile, so the command did not run"];
    argv[last] = wrapped;
    if (!dryRun) log({ mode: 'sandboxed', sessionId: req.sessionId ?? null, cwd: req.cwd, text: decision.text?.slice(0, 200) ?? null });
    return ['sandboxed', ...argv];
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

let inode = 0;
// Stops taking connections and removes the socket if it is still this helper's, so a new helper
// can take it at once. A reply already being written still goes out.
function stopListening(): void {
  try {
    if (statSync(SOCKET).ino === inode) unlinkSync(SOCKET);
  } catch {
    // Already gone, or another helper's.
  }
  try {
    if (readFileSync(`${SOCKET}.pid`, 'utf8').trim() === String(process.pid)) unlinkSync(`${SOCKET}.pid`);
  } catch {
    // Already gone.
  }
  server.close();
}

function shutdown(): never {
  stopListening();
  process.exit(0);
}

let idle: NodeJS.Timeout | undefined;
const idleSeconds = Number(process.env.CC_SANDBOX_IDLE_SECONDS || 0);
function stillWanted(): void {
  if (!idleSeconds) return;
  clearTimeout(idle);
  idle = setTimeout(shutdown, idleSeconds * 1000);
}

if (await answers(SOCKET)) process.exit(0);
try {
  unlinkSync(SOCKET);
} catch {
  // No stale socket.
}

STAMP = codeStamp();
let startupPolicy: SandboxSettings | null = null;
try {
  startupPolicy = readPolicy(CONFIG_DIR);
  mkdirSync(TMP_DIR, { recursive: true, mode: 0o700 });
  const tmp = lstatSync(TMP_DIR);
  if (!tmp.isDirectory() || tmp.uid !== process.getuid?.()) throw new Error(`${TMP_DIR} is not a folder of the user's own`);
  process.env.CLAUDE_CODE_TMPDIR = TMP_DIR;
  SESSION = sessionKey(startupPolicy);
  await SandboxManager.initialize(sessionConfig(startupPolicy));
  // Seatbelt reads the profile only when a call starts, so a profile it refuses, from a broken
  // extra-rules.sb, say, is found here, once, by running `true` under it.
  const probe = await wrap({ command: 'true', cwd: '/var/empty', shell: '/bin/bash', commandText: null }, { dryRun: true });
  // A policy that changed while the sandbox was set up wants a new helper, which the next call starts.
  if (probe[0] === 'restart') process.exit(0);
  if (probe[0] !== 'sandboxed') throw new Error(`the sandbox could not be built: ${probe.slice(1).join(' ')}`);
  const run = spawnSync(probe[1] ?? '/bin/bash', probe.slice(2), { encoding: 'utf8', timeout: 10_000 });
  if (run.status !== 0) throw new Error(`Seatbelt refused the sandbox profile: ${(run.stderr || run.error?.message || '').trim().slice(0, 300)}`);
} catch (e) {
  STARTUP_PROBLEM = { message: message(e), fromPolicy: startupPolicy === null, at: Date.now() };
  log({ mode: 'refused', message: STARTUP_PROBLEM.message });
}

const server = createServer((req, res) => {
  stillWanted();
  const route = req.method === 'POST' ? req.url : undefined;
  if (route !== '/wrap' && route !== '/check' && route !== '/seen') {
    res.writeHead(404).end();
    return;
  }
  readBody(req)
    .then(body => (route === '/check' ? check(parseCheck(body)) : route === '/seen' ? seen(body) : wrap(parseRequest(body))))
    .catch((e: unknown) => ['refused', message(e)])
    .then(reply => {
      if (reply[0] === 'refused') log({ mode: 'refused', message: reply[1] });
      if (reply[0] === 'restart') stopListening();
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(reply.map(f => `${f}\0`).join(''), () => {
        if (reply[0] === 'restart') process.exit(0);
      });
    })
    // A reply that cannot be written leaves the prefix without one, so it runs nothing. Node
    // would otherwise end the helper on the unhandled rejection.
    .catch((e: unknown) => {
      log({ mode: 'error', message: message(e) });
      res.destroy();
    });
});

// Only the user may connect: the socket is created 0600.
const umask = process.umask(0o177);
server.listen(SOCKET, () => {
  process.umask(umask);
  inode = statSync(SOCKET).ino;
  writeFileSync(`${SOCKET}.pid`, `${process.pid}\n`);
  stillWanted();
});

// Another helper that took the socket over, or a socket removed by hand, ends this one.
setInterval(() => {
  try {
    if (statSync(SOCKET).ino !== inode) process.exit(0);
  } catch {
    process.exit(0);
  }
}, 5000);

// The watchdog. sandbox-runtime's proxy looks each allowed domain up with dns.lookup before it
// connects, on libuv's pool of threads, and a lookup stays queued after the connection that asked
// for it is gone. Slow lookups from more connections than libuv runs at once, half the pool's
// threads, then hold up every later one: an allowed domain gets 502 Bad Gateway after the proxy's
// 30-second connect timeout, a denied one, never looked up, is still refused at once, and the queue
// outlasts the load that built it. A lookup of localhost waits in the same queue. When it has not
// come back within a minute, the helper exits and the next call starts one with a new proxy. That
// costs every process still running under this proxy its network, connections that were still open
// included, until the process is started again: a shorter wait would cost them that for queues that
// clear by themselves, and with 64 threads, 32 lookups at once, a minute's wait is hundreds of slow
// ones. The wait is counted in ticks, not by the clock, so that a Mac waking from sleep does not
// look like a stall.
const LOOKUP_TICK_MS = 10_000;
const LOOKUP_STALL_TICKS = 6;
let lookupTicks: number | null = null;
setInterval(() => {
  if (lookupTicks === null) {
    lookupTicks = 0;
    lookup('localhost', () => {
      lookupTicks = null;
    });
  } else if (++lookupTicks >= LOOKUP_STALL_TICKS) {
    const reason = `the proxy's DNS lookups waited ${(LOOKUP_STALL_TICKS * LOOKUP_TICK_MS) / 1000} seconds, so new connections to allowed domains were failing: this helper stops, and the next call starts a new one. A process still running under this helper has no network until it is started again`;
    process.stderr.write(`${new Date().toISOString()} ${reason}\n`);
    log({ mode: 'stalled', message: reason });
    // process.exit would first wait for the lookups still running, which are what stalled: one that
    // took 30 seconds held it for 30. SIGKILL ends the helper at once,
    // and its connections with it.
    stopListening();
    process.kill(process.pid, 'SIGKILL');
  }
}, LOOKUP_TICK_MS);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// A stand-in for lib/daemon.ts in prefix.test.sh: the same socket protocol, no sandbox.
//
// It logs each request, with its own pid, to FAKE_HELPER_LOG and replies
// `unsandboxed <shell> -c <command>`, so the call runs as written, and answers every /check with
// `ok`. FAKE_HELPER_REPLY=refused makes it refuse every call, and FAKE_HELPER_CHECK=refused every
// check, or =unconfigured every check as a configuration that cannot be used. A check for a tool call registers it, and /seen reports it seen once a /wrap from its
// session came after it, as the real helper does. FAKE_HELPER_FORGET=1 makes /seen answer
// unknown, as a helper that restarted does. A file at FAKE_HELPER_RESTART_ONCE makes it reply restart once,
// deleting the file, and exit, as the real helper does when its code changes.

import { appendFileSync, existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { startDetached } from '../lib/daemon-process.ts';

if (process.argv[2] === '--spawn') {
  process.exit((await startDetached(fileURLToPath(import.meta.url), process.argv[3] ?? '', process.argv.slice(4))) ? 0 : 1);
}

const socket = process.argv[2] ?? '';
try {
  unlinkSync(socket);
} catch {
  // No stale socket.
}

const registered: { id: string; session: string; at: number }[] = [];
const lastWrap = new Map<string, number>();

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c.toString('utf8')));
  req.on('end', () => {
    const r = JSON.parse(body) as { command: string; cwd: string; shell: string; commandText: string | null; sessionId?: string; toolUseId?: string };
    if (process.env.FAKE_HELPER_LOG) appendFileSync(process.env.FAKE_HELPER_LOG, JSON.stringify({ pid: process.pid, url: req.url, ...r }) + '\n');
    const once = process.env.FAKE_HELPER_RESTART_ONCE;
    let reply: string[];
    if (once && existsSync(once)) {
      unlinkSync(once);
      reply = ['restart'];
      server.close();
      unlinkSync(socket);
    } else if (req.url === '/check') {
      const check = process.env.FAKE_HELPER_CHECK;
      reply = check === 'refused' ? ['refused', 'the fake helper is unhealthy'] : check === 'unconfigured' ? ['refused', "the sandbox's configuration for /p cannot be used: /p/.claude/settings.json is not valid JSON"] : ['ok'];
      if (reply[0] === 'ok' && r.toolUseId && r.sessionId) registered.push({ id: r.toolUseId, session: r.sessionId, at: Date.now() });
    } else if (req.url === '/seen') {
      const reg = registered.find(x => x.id === r.toolUseId);
      const before = reg ? lastWrap.get(reg.session) : undefined;
      if (process.env.FAKE_HELPER_FORGET === '1' || !reg) reply = ['unknown'];
      else if ((before ?? -1) >= reg.at) reply = ['seen'];
      else reply = ['pending'];
    } else if (process.env.FAKE_HELPER_REPLY === 'refused') {
      reply = ['refused', 'the fake helper refuses'];
    } else {
      if (r.sessionId) lastWrap.set(r.sessionId, Date.now());
      reply = ['unsandboxed', r.shell, '-c', r.command];
    }
    res.end(reply.map(f => `${f}\0`).join(''), () => {
      if (reply[0] === 'restart') process.exit(0);
    });
  });
});
server.listen(socket, () => writeFileSync(`${socket}.pid`, `${process.pid}\n`));

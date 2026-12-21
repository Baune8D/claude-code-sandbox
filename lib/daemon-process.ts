// Starting the sandbox helper in the background and telling whether one answers on its socket.
// Shared by the helper and the test suite's fake helper.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, rmdirSync, statSync } from 'node:fs';
import { connect } from 'node:net';

// Whether something accepts connections on the socket.
export function answers(socket: string): Promise<boolean> {
  return new Promise(resolve => {
    const c = connect(socket);
    c.once('connect', () => {
      c.destroy();
      resolve(true);
    });
    c.once('error', () => resolve(false));
  });
}

// Takes the lock that lets one caller start a helper while others wait for it. A lock older than
// staleMs was left by a caller that died, and is taken over.
function takeStartLock(lock: string, staleMs = 10000): boolean {
  try {
    mkdirSync(lock);
    return true;
  } catch {
    try {
      if (Date.now() - statSync(lock).mtimeMs < staleMs) return false;
      rmdirSync(lock);
      mkdirSync(lock);
      return true;
    } catch {
      return false;
    }
  }
}

// Starts `script <socket> <args…>` in a session of its own, so it outlives the Bash-tool call that
// started it and is not stopped with that call's processes, and waits until it answers.
// Callers that start at once start one helper between them. Resolves true when a helper
// answers, also one another caller started.
export async function startDetached(script: string, socket: string, args: readonly string[] = [], timeoutMs = 5000): Promise<boolean> {
  if (await answers(socket)) return true;
  const lock = `${socket}.starting`;
  const mine = takeStartLock(lock);
  try {
    if (mine && !(await answers(socket))) {
      const log = openSync(`${socket}.log`, 'a');
      const child = spawn(process.execPath, [...process.execArgv, script, socket, ...args], { cwd: '/', detached: true, stdio: ['ignore', log, log] });
      // A child that cannot start is a helper that does not answer, which the wait below reports.
      child.on('error', () => undefined);
      child.unref();
      closeSync(log);
    }
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      if (await answers(socket)) return true;
      await new Promise(r => setTimeout(r, 25));
    }
    return false;
  } finally {
    if (mine) {
      try {
        rmdirSync(lock);
      } catch {
        // Taken over as stale.
      }
    }
  }
}

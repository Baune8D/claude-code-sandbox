// Carries sandbox-runtime's open fix for its CONNECT tunnel, anthropics/sandbox-runtime#781 for
// #606 and #756: when the server closed the connection, the proxy destroyed the client socket and
// dropped what was still queued for it, which cut large downloads short. pipe() already ends the
// client socket after the last byte, so only a close with an error destroys it now.
//
// install.sh runs this on the copy it installs, and npm install on a checkout's. It fails when the
// line is not there exactly once, as after a release with the fix: then remove this file.
//
// Usage: node lib/patch-sandbox-runtime.ts [http-proxy.js]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const file = process.argv[2] ?? createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime/dist/sandbox/http-proxy.js');
const before = "upstream.on('close', () => socket.destroy());";
const after = "upstream.on('close', hadError => { if (hadError) socket.destroy(); });";

const text = readFileSync(file, 'utf8');
if (!text.includes(after)) {
  const count = text.split(before).length - 1;
  if (count !== 1) {
    console.error(`${file} has the tunnel line to patch ${count} times, not once. If a sandbox-runtime release fixed the tunnel, remove lib/patch-sandbox-runtime.ts.`);
    process.exit(1);
  }
  writeFileSync(file, text.replace(before, after));
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../lib/patch-sandbox-runtime.ts', import.meta.url));
const BEFORE = "upstream.on('close', () => socket.destroy());";
const AFTER = "upstream.on('close', hadError => { if (hadError) socket.destroy(); });";

function copy(text: string): string {
  const file = join(mkdtempSync(join(tmpdir(), 'srt-patch-')), 'http-proxy.js');
  writeFileSync(file, text);
  return file;
}

function patch(file: string) {
  return spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
}

describe('patch-sandbox-runtime', () => {
  it('makes the tunnel destroy the client socket only when the server closed with an error', () => {
    const file = copy(`a\n            ${BEFORE}\nb\n`);
    const result = patch(file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(file, 'utf8'), `a\n            ${AFTER}\nb\n`);
  });

  it('leaves a file it patched alone', () => {
    const file = copy(`            ${BEFORE}\n`);
    patch(file);
    const result = patch(file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(file, 'utf8'), `            ${AFTER}\n`);
  });

  it('fails, saying what to remove, when the line is not there, as after a release with the fix', () => {
    const file = copy('upstream.on("close", onClose);\n');
    const result = patch(file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /remove lib\/patch-sandbox-runtime\.ts/);
    assert.equal(readFileSync(file, 'utf8'), 'upstream.on("close", onClose);\n');
  });

  it('fails when the line is there more than once', () => {
    const file = copy(`${BEFORE}\n${BEFORE}\n`);
    assert.equal(patch(file).status, 1);
  });

  it('has patched the sandbox-runtime this checkout installed', () => {
    const file = createRequire(import.meta.url).resolve('@anthropic-ai/sandbox-runtime/dist/sandbox/http-proxy.js');
    assert.ok(readFileSync(file, 'utf8').includes(AFTER), `${file} does not carry the tunnel fix`);
  });
});

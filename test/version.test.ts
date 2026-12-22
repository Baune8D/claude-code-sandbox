// node --test test/version.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { layerProblem } from '../lib/settings.ts';
import { VERSION, compareVersions, isVersion } from '../lib/version.ts';

describe('the version', () => {
  it('is one a release tag can carry, and the same in package-lock.json', () => {
    assert.ok(isVersion(VERSION), VERSION);
    const lock = JSON.parse(readFileSync(join(import.meta.dirname, '../package-lock.json'), 'utf8')) as { version: string; packages: Record<string, { version: string }> };
    assert.equal(lock.version, VERSION);
    assert.equal(lock.packages['']?.version, VERSION);
  });

  it('compares by number, part by part, with or without the v of a tag', () => {
    assert.ok(compareVersions('0.9.0', '0.10.0') < 0);
    assert.ok(compareVersions('1.0.0', '0.99.99') > 0);
    assert.equal(compareVersions('v1.2.3', '1.2.3'), 0);
  });

  it('is three numbers and nothing else, so that no other text of a release is shown', () => {
    for (const value of ['1.2', '1.2.3-beta', 'latest', '1.2.3\nrun this', '', 1, null]) assert.equal(isVersion(value), false, String(value));
  });
});

describe('sandbox.minimumVersion', () => {
  const asking = (minimumVersion: unknown, rest = {}) => ({ sandbox: { minimumVersion, ...rest } });

  it('accepts this version and an older one', () => {
    assert.equal(layerProblem(asking('0.2.0'), '0.2.0'), null);
    assert.equal(layerProblem(asking('0.1.9'), '0.2.0'), null);
  });

  it('refuses under an older copy, saying how to update, before anything else in the file', () => {
    const problem = layerProblem(asking('0.3.0', { seatbelt: { fromTheFuture: true } }), '0.2.0') ?? '';
    assert.match(problem, /asks for claude-code-sandbox 0\.3\.0 or newer, and 0\.2\.0 is installed: run `claude-sandbox update`/);
  });

  it('refuses one that is not a version', () => {
    for (const value of ['newest', '1', 2]) assert.equal(layerProblem(asking(value), '0.2.0'), 'its sandbox.minimumVersion is not a version such as 1.2.0');
  });
});

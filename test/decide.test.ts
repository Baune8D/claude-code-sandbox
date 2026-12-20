// node --test test/decide.test.ts

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Passes, decide } from '../lib/decide.ts';

describe('decide', () => {
  it('sandboxes a call whose command text could not be read', () => {
    assert.deepEqual(decide(null, ['*']), { mode: 'sandboxed', text: null });
    assert.deepEqual(decide(null, [], true), { mode: 'sandboxed', text: null });
  });

  it('runs a call a pass names outside the sandbox, whatever its shape', () => {
    assert.deepEqual(decide('cd web && FOO=1 npx playwright install | tail -1', [], true), {
      mode: 'unsandboxed',
      reason: 'dangerouslyDisableSandbox',
      text: 'cd web && FOO=1 npx playwright install | tail -1',
    });
  });

  it('sandboxes a call no exclusion names', () => {
    assert.deepEqual(decide('npm test', ['git branch *']), { mode: 'sandboxed', text: 'npm test' });
  });

  it('runs a call that starts with nosandbox outside the sandbox', () => {
    assert.deepEqual(decide('nosandbox brew upgrade', []), {
      mode: 'unsandboxed',
      reason: 'nosandbox',
      text: 'nosandbox brew upgrade',
    });
  });

  it('takes nosandbox out also when the rest of the call is chained', () => {
    assert.equal(decide('nosandbox open . && echo done', []).mode, 'unsandboxed');
  });

  it('does not take out a call that only mentions nosandbox later', () => {
    assert.equal(decide('echo nosandbox', []).mode, 'sandboxed');
  });

  it('runs a simple command an exclusion names outside the sandbox', () => {
    assert.deepEqual(decide('git branch -a', ['ls *', 'git branch *']), {
      mode: 'unsandboxed',
      reason: 'excludedCommands',
      text: 'git branch -a',
    });
  });

  it('keeps an excluded command in the sandbox when it is chained with another', () => {
    assert.equal(decide('git branch -a && rm -rf ~', ['git branch *']).mode, 'sandboxed');
  });

  it('keeps an excluded command in the sandbox when it carries a substitution', () => {
    assert.equal(decide('git branch $(cat ~/.ssh/id_ed25519)', ['git branch *']).mode, 'sandboxed');
  });

  it('sandboxes everything when there are no exclusions', () => {
    assert.equal(decide('git branch -a', []).mode, 'sandboxed');
  });
});

describe('Passes', () => {
  const HOUR = 60 * 60 * 1000;
  let clock = 0;
  const now = () => clock;

  it('lets the session\'s first call with the flagged text out, once', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open https://example.com', true);
    assert.equal(passes.take('s-1', 'open https://example.com'), true);
    assert.equal(passes.take('s-1', 'open https://example.com'), false);
  });

  it('gives no pass to a call the hook named without the flag', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', false);
    assert.equal(passes.take('s-1', 'open .'), false);
  });

  it('takes the pass back when the same text comes again without the flag, as after a refused prompt', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', true);
    passes.note('s-1', 'open .', false);
    assert.equal(passes.take('s-1', 'open .'), false);
  });

  it('keeps one pass for a text flagged twice, as after a refused prompt and a retry', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', true);
    passes.note('s-1', 'open .', true);
    assert.equal(passes.take('s-1', 'open .'), true);
    assert.equal(passes.take('s-1', 'open .'), false);
  });

  it('does not let another session use the pass', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', true);
    assert.equal(passes.take('s-2', 'open .'), false);
    assert.equal(passes.take(null, 'open .'), false);
    assert.equal(passes.take('s-1', 'open .'), true);
  });

  it('does not let another text use the pass, so a text Claude Code changed stays in the sandbox', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'echo hi > nul', true);
    assert.equal(passes.take('s-1', 'echo hi > /dev/null'), false);
    assert.equal(passes.take('s-1', null), false);
  });

  it('tells texts apart that differ only in a trailing newline', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'cat <<EOF\nx\nEOF\n', true);
    assert.equal(passes.take('s-1', 'cat <<EOF\nx\nEOF'), false);
    assert.equal(passes.take('s-1', 'cat <<EOF\nx\nEOF\n'), true);
  });

  it('keeps the session and the text apart, whatever characters they hold', () => {
    const passes = new Passes(HOUR, now);
    passes.note('s', '1 open .', true);
    assert.equal(passes.take('s 1', 'open .'), false);
  });

  it('lets a pass expire after its lifetime', () => {
    clock = 0;
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', true);
    clock = HOUR + 1;
    assert.equal(passes.take('s-1', 'open .'), false);
  });

  it('keeps a pass while the developer is asked, within its lifetime', () => {
    clock = 0;
    const passes = new Passes(HOUR, now);
    passes.note('s-1', 'open .', true);
    clock = HOUR - 1;
    assert.equal(passes.take('s-1', 'open .'), true);
  });
});

// node --test test/command-text.test.ts

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { COMMAND_TEXT_VAR, commandText, cwdFileOf, firstWord, matchesPattern, parseWord, simpleWords } from '../lib/command-text.ts';

const word = (s: string) => parseWord(s, 0)?.value ?? null;

describe('parseWord', () => {
  it('reads a bare word up to a space', () => {
    assert.deepEqual(parseWord('git rebase', 0), { value: 'git', end: 3 });
  });

  it('removes single quotes and keeps what is inside literally', () => {
    assert.equal(word("'a b $HOME `x`'"), 'a b $HOME `x`');
  });

  it("joins quoted pieces, as Claude Code writes a ' inside a quoted command", () => {
    assert.equal(word("'it'\\''s'"), "it's");
    assert.equal(word(`'it'"'"'s'`), "it's");
  });

  it('resolves the escapes double quotes allow', () => {
    assert.equal(word('"a \\"b\\" \\\\ c"'), 'a "b" \\ c');
  });

  it('drops a backslash-newline inside double quotes, as the shell does', () => {
    assert.equal(word('"a\\\nb"'), 'ab');
  });

  it('keeps a backslash before other characters inside double quotes', () => {
    assert.equal(word('"a\\nb"'), 'a\\nb');
  });

  it("resolves $'…' escapes", () => {
    assert.equal(word("$'a\\nb\\t\\x41\\101\\'\\\\'"), "a\nb\tAA'\\");
  });

  it('resolves a backslash outside quotes', () => {
    assert.equal(word('a\\ b'), 'a b');
  });

  for (const [what, s] of [
    ['an expansion in double quotes', '"$HOME"'],
    ['a command substitution in double quotes', '"`id`"'],
    ['an unquoted expansion', '$HOME'],
    ['a semicolon', 'a;b'],
    ['a pipe', 'a|b'],
    ['an ampersand', 'a&'],
    ['a redirect', 'a>b'],
    ['a glob', 'a*'],
    ['a question mark', 'a?'],
    ['a bracket', 'a[1]'],
    ['a brace', 'a{b,c}'],
    ['a newline', 'a\nb'],
    ['a parenthesis', '(a)'],
    ['a leading tilde', '~/x'],
    ['a leading hash', '#x'],
    ['an unterminated single quote', "'abc"],
    ['an unterminated double quote', '"abc'],
    ["an unterminated $'…'", "$'abc"],
    ['a trailing backslash', 'a\\'],
    ['an empty string', ''],
  ] as [string, string][]) {
    it(`refuses ${what}`, () => assert.equal(parseWord(s, 0), null));
  }

  it('allows a tilde or a hash inside a word', () => {
    assert.equal(word('a~b#c'), 'a~b#c');
  });

  it('starts at the given index', () => {
    assert.deepEqual(parseWord("eval 'x y' rest", 5), { value: 'x y', end: 10 });
  });
});

describe('simpleWords', () => {
  it('splits plain words on spaces and tabs', () => {
    assert.deepEqual(simpleWords('  git\trebase   main '), ['git', 'rebase', 'main']);
  });

  it('keeps a quoted argument as one word', () => {
    assert.deepEqual(simpleWords("git commit -m 'fix the (thing)'"), ['git', 'commit', '-m', 'fix the (thing)']);
  });

  for (const [what, s] of [
    ['a chain', 'git status && rm -rf x'],
    ['a sequence', 'git status; rm -rf x'],
    ['a second line', 'git status\nrm -rf x'],
    ['a redirect', 'git log > out.txt'],
    ['a substitution', 'git checkout $(git rev-parse HEAD)'],
    ['an empty command', '   '],
  ] as [string, string][]) {
    it(`gives null for ${what}`, () => assert.equal(simpleWords(s), null));
  }
});

describe('firstWord', () => {
  it('reads the first word whatever follows', () => {
    assert.equal(firstWord('  nosandbox open x && rm y'), 'nosandbox');
  });

  it('gives null when the first word is not plain', () => {
    assert.equal(firstWord('$(nosandbox)'), null);
  });
});

describe('commandText', () => {
  const claudeString = (inner: string) =>
    `source /Users/x/.claude/shell-snapshots/snapshot-bash-1-a.sh 2>/dev/null || true && export TMPDIR=/tmp/claude-501 && eval ${inner} < /dev/null && pwd -P >| /tmp/claude-501/cwd-95a7`;

  it('prefers the text Claude Code carries in the environment', () => {
    assert.equal(commandText(claudeString("'echo inline'"), { [COMMAND_TEXT_VAR]: 'echo carried' }), 'echo carried');
  });

  it('accepts an empty carried text', () => {
    assert.equal(commandText('anything', { [COMMAND_TEXT_VAR]: '' }), '');
  });

  it('reads a quoted inline command', () => {
    assert.equal(commandText(claudeString("'echo chain-a && echo chain-b'"), {}), 'echo chain-a && echo chain-b');
  });

  it('reads an unquoted inline command', () => {
    assert.equal(commandText(claudeString('pwd'), {}), 'pwd');
  });

  it('reads a call without stdin redirected', () => {
    assert.equal(commandText("x && eval 'sleep 2' && pwd -P >| /tmp/claude-2679-cwd", {}), 'sleep 2');
  });

  it("is not misled by eval or Claude Code's tail inside the command", () => {
    const inner = "'eval foo && pwd -P >| /tmp/a; echo eval x'";
    assert.equal(commandText(claudeString(inner), {}), 'eval foo && pwd -P >| /tmp/a; echo eval x');
  });

  it('gives null for a string without the tail', () => {
    assert.equal(commandText("bash ${CLAUDE_PLUGIN_ROOT}/hooks/run-hook.sh add-worktree-dirs", {}), null);
  });

  it('gives null when the eval word cannot be read', () => {
    assert.equal(commandText("x && eval 'unterminated < /dev/null && pwd -P >| /tmp/c", {}), null);
  });

  it('gives null for an empty string', () => {
    assert.equal(commandText('', {}), null);
  });
});

describe('matchesPattern', () => {
  it('matches a pattern ending in * with one or more further words', () => {
    assert.equal(matchesPattern(['git', 'rebase', 'main'], 'git rebase *'), true);
    assert.equal(matchesPattern(['git', 'push', '-u', 'origin', 'x'], 'git push -u *'), true);
  });

  it('needs at least one word for the *', () => {
    assert.equal(matchesPattern(['git', 'rebase'], 'git rebase *'), false);
  });

  it('compares whole words', () => {
    assert.equal(matchesPattern(['git', 'rebasex', 'main'], 'git rebase *'), false);
    assert.equal(matchesPattern(['git', 'push', 'origin'], 'git push -u *'), false);
  });

  it('matches a pattern without * exactly', () => {
    assert.equal(matchesPattern(['git', 'stash'], 'git stash'), true);
    assert.equal(matchesPattern(['git', 'stash', 'pop'], 'git stash'), false);
  });

  it('ignores surrounding and repeated spaces in the pattern', () => {
    assert.equal(matchesPattern(['git', 'pull'], '  git   pull '), true);
  });
});

describe('cwdFileOf', () => {
  const call = (file: string) => `source /Users/dev/.claude/shell-snapshots/snapshot-bash-x.sh 2>/dev/null || true && eval 'ls' < /dev/null && pwd -P >| ${file}`;

  it('names the file a Bash-tool call writes its working directory to', () => {
    assert.equal(cwdFileOf(call('/tmp/claude-fba5-cwd')), '/tmp/claude-fba5-cwd');
    assert.equal(cwdFileOf(call('/private/tmp/claude-0a1b2c-cwd')), '/private/tmp/claude-0a1b2c-cwd');
  });

  it('names nothing that is not shaped as Claude Code names it, so that no other file is opened', () => {
    for (const file of ['/Users/dev/.ssh/authorized_keys', '/tmp/claude-fba5-cwd/../x', '/tmp/claude--cwd', '/tmp/claude-fba5-cwdx', '/var/tmp/claude-fba5-cwd']) {
      assert.equal(cwdFileOf(call(file)), null, file);
    }
  });

  it('names nothing for a string without the ending', () => {
    assert.equal(cwdFileOf('ls -la'), null);
    assert.equal(cwdFileOf("eval 'pwd -P >| /tmp/claude-fba5-cwd; x'"), null);
  });
});

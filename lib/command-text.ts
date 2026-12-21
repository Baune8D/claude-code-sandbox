// Reading the command the model wrote out of the string Claude Code builds around it, and
// telling whether it is a simple command.

export const COMMAND_TEXT_VAR = '__CLAUDE_CC_COMMAND_TEXT';

export interface Word {
  value: string;
  end: number;
}

const ANSI_C_ESCAPES: Readonly<Record<string, string>> = {
  n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v',
};
const OPERATORS = '|&;<>()$`\n*?[]{}';

// One shell word starting at s[i]: quotes, $'…' and backslashes are resolved. Returns null for
// anything a word cannot hold without the shell interpreting it (an unquoted operator, a glob,
// a newline, an expansion, or a leading ~ or #), so a caller can treat null as "not a simple
// command".
export function parseWord(s: string, i: number): Word | null {
  let value = '';
  const start = i;
  while (i < s.length && s.charAt(i) !== ' ' && s.charAt(i) !== '\t') {
    const c = s.charAt(i);
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return null;
      value += s.slice(i + 1, j);
      i = j + 1;
    } else if (c === '$' && s.charAt(i + 1) === "'") {
      i += 2;
      for (;;) {
        if (i >= s.length) return null;
        const d = s.charAt(i);
        if (d === "'") { i++; break; }
        if (d !== '\\') { value += d; i++; continue; }
        const e = s.charAt(i + 1);
        const escaped = ANSI_C_ESCAPES[e];
        if (escaped !== undefined) { value += escaped; i += 2; continue; }
        if (e === 'x') {
          const hex = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 2))?.[0];
          if (hex === undefined) return null;
          value += String.fromCharCode(parseInt(hex, 16));
          i += 2 + hex.length;
          continue;
        }
        const octal = /^[0-7]{1,3}/.exec(s.slice(i + 1))?.[0];
        if (octal === undefined) return null;
        value += String.fromCharCode(parseInt(octal, 8));
        i += 1 + octal.length;
      }
    } else if (c === '"') {
      i++;
      for (;;) {
        if (i >= s.length) return null;
        const d = s.charAt(i);
        if (d === '"') { i++; break; }
        if (d === '$' || d === '`') return null;
        const next = s.charAt(i + 1);
        if (d === '\\' && next === '\n') { i += 2; continue; }
        if (d === '\\' && next !== '' && '"\\$`'.includes(next)) { value += next; i += 2; continue; }
        value += d;
        i++;
      }
    } else if (c === '\\') {
      const next = s.charAt(i + 1);
      if (next === '' || next === '\n') return null;
      value += next;
      i += 2;
    } else if (OPERATORS.includes(c) || ((c === '~' || c === '#') && i === start)) {
      return null;
    } else {
      value += c;
      i++;
    }
  }
  return i === start ? null : { value, end: i };
}

// The words of a command made only of plain words, or null.
export function simpleWords(text: string): string[] | null {
  const words: string[] = [];
  let i = 0;
  for (;;) {
    while (text.charAt(i) === ' ' || text.charAt(i) === '\t') i++;
    if (i >= text.length) return words.length > 0 ? words : null;
    const w = parseWord(text, i);
    if (!w) return null;
    words.push(w.value);
    i = w.end;
  }
}

// The first word of a command, whatever follows it, or null.
export function firstWord(text: string): string | null {
  return parseWord(text.trimStart(), 0)?.value ?? null;
}

// The command the model wrote: Claude Code carries it in COMMAND_TEXT_VAR, or inlines it as
// `eval <word> [< /dev/null] && pwd -P >| <file>` at the end of the string. Null when neither
// is there.
export function commandText(cmd: string, env: NodeJS.ProcessEnv): string | null {
  const carried = env[COMMAND_TEXT_VAR];
  if (carried !== undefined) return carried;
  const tail = /^(\s+<\s*\/dev\/null)?\s+&&\s+pwd -P >\| \S+$/;
  for (let at = cmd.lastIndexOf('eval '); at >= 0; at = cmd.lastIndexOf('eval ', at - 1)) {
    const w = parseWord(cmd, at + 5);
    if (w && tail.test(cmd.slice(w.end))) return w.value;
    if (at === 0) break;
  }
  return null;
}

// The file a Bash-tool call writes its working directory to at its end, `pwd -P >| <file>`, when the
// string ends so and the file is named as Claude Code names it, /tmp/claude-<hex>-cwd; null
// otherwise. The sandbox opens that one file for the call, so that the call's ending works whatever
// the configuration opens.
export function cwdFileOf(cmd: string): string | null {
  const m = /\s&&\s+pwd -P >\| (\/(?:private\/)?tmp\/claude-[0-9a-f]+-cwd)$/.exec(cmd);
  return m?.[1] ?? null;
}

// Whether the words match an excludedCommands entry in Claude Code's Bash rule syntax: words
// that must match exactly, optionally followed by ` *` for one or more further words.
export function matchesPattern(words: readonly string[], pattern: string): boolean {
  const p = pattern.trim().split(/\s+/);
  if (p[p.length - 1] === '*') {
    const fixed = p.slice(0, -1);
    return words.length > fixed.length && fixed.every((w, k) => words[k] === w);
  }
  return words.length === p.length && p.every((w, k) => words[k] === w);
}

// Whether a Bash-tool call runs in this sandbox or outside it, as Claude Code's own sandbox
// decided: a call the model sent with dangerouslyDisableSandbox, a simple command that an
// excludedCommands entry names, and a call that starts with nosandbox, run outside; everything
// else runs in it.

import { firstWord, matchesPattern, simpleWords } from './command-text.ts';

export type Decision =
  | { mode: 'unsandboxed'; reason: 'dangerouslyDisableSandbox' | 'nosandbox' | 'excludedCommands'; text: string }
  | { mode: 'sandboxed'; text: string | null };

// text is the command the model wrote, or null when it could not be read out of Claude Code's
// string, which keeps the call in the sandbox. flagged is whether a pass names the call, see Passes.
export function decide(text: string | null, exclusions: readonly string[], flagged = false): Decision {
  if (text === null) return { mode: 'sandboxed', text };
  if (flagged) return { mode: 'unsandboxed', reason: 'dangerouslyDisableSandbox', text };
  if (firstWord(text) === 'nosandbox') return { mode: 'unsandboxed', reason: 'nosandbox', text };
  const words = simpleWords(text);
  if (words && exclusions.some(p => matchesPattern(words, p))) return { mode: 'unsandboxed', reason: 'excludedCommands', text };
  return { mode: 'sandboxed', text };
}

// The calls the model sent with dangerouslyDisableSandbox, which the guard's pre-call hook names
// before Claude Code asks the developer. The prefix cannot name the call, only its session and its
// command, so a pass is for one session and one command text, and is used up by the first call of
// that session with that text. A call the hook names without the flag takes the pass back, so a
// flagged call the developer refused does not let a later one with the same text out. A text Claude
// Code changed on the way, or a pass the helper lost when it restarted, keeps the call in the
// sandbox. A `!` command passes no hook, so one the developer types with the text of a flagged call
// they refused uses its pass: accepted, see the README's "Leaving the sandbox".
export class Passes {
  readonly #passes = new Map<string, number>();
  readonly #lifetimeMs: number;
  readonly #now: () => number;

  constructor(lifetimeMs: number, now: () => number = Date.now) {
    this.#lifetimeMs = lifetimeMs;
    this.#now = now;
  }

  // A call the guard's pre-call hook let through, with or without the flag.
  note(sessionId: string, text: string, flagged: boolean): void {
    this.#expire();
    const key = JSON.stringify([sessionId, text]);
    if (flagged) this.#passes.set(key, this.#now());
    else this.#passes.delete(key);
  }

  // Whether a pass names the call, which uses it up.
  take(sessionId: string | null, text: string | null): boolean {
    this.#expire();
    if (sessionId === null || text === null) return false;
    return this.#passes.delete(JSON.stringify([sessionId, text]));
  }

  #expire(): void {
    const now = this.#now();
    for (const [key, at] of this.#passes) if (now - at > this.#lifetimeMs) this.#passes.delete(key);
  }
}

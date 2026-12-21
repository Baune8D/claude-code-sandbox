# claude-code-sandbox

A Seatbelt sandbox for Claude Code on macOS that replaces Claude Code's built-in one, built on
`@anthropic-ai/sandbox-runtime`. Read `README.md` first: how the prefix, the helper, the guard
and the file check work, what the policy opens and closes, and what it depends on.

## What the sandbox is for

It is a guard rail, not containment. It keeps Claude away from the developer's credentials,
identities and what they reach, so that Claude does not query something sensitive just because
the access is there. The agent is not treated as an adversary: the sandbox is not built against
prompt injection or an agent that wants out, and a known way out of it is not a bug to close.

Developers must be able to do their work with Claude inside it. When a rule gets in the way of
that work, the work wins, and the README says what was given up.

## How it is built

- **Auto mode is the baseline.** Claude Code's classifier decides what may run, and the sandbox
  only limits what an approved command can reach. Add no permission rule that approves commands
  past the classifier.
- **Stay close to sandbox-runtime.** Let it draw the profile, its own protections and the policy's
  denies. Use its options, such as `allowGitConfig`, before a rule of our own, and add to what it
  does rather than redo it.
- **Keep the package minimal.** Write no code for what sandbox-runtime or Claude Code already do,
  nor for a case no one has run into.
- **Keep the policy movable.** `policy/settings.json` has the shape of Claude Code's `sandbox`
  settings, so its block could move into Claude Code's own settings. The one key of our own is
  `network.deniedLocalPorts`. The README's comparison with Claude Code's sandbox lists every
  difference in behaviour.
- **Keep fixes only this sandbox can express.** Supporting what Claude Code's sandbox cannot is
  why this one exists, so a rule in `policy/extra-rules.sb` stays even though Claude Code's
  sandbox cannot have it. Each rule there says which public tool needs it.
- **Rely as little as possible on internals**, of sandbox-runtime or of Claude Code. Where one
  cannot be avoided, the README names it, and something catches a change: a test where a test can
  see it, as `test:sandbox` does for the profile text `injectRules` looks for, or otherwise the
  guard's check after each call.

Hold every change against these:

- **Protect credentials, identities and what they reach**: the read denies, the credential
  variables and the network allowlist.
- **Open of sandbox-runtime's own protections only what developers need**, and keep the rest
  closed.
  - Opened below the folder a call starts in, when `allowWrite` opens it: all of `.claude`,
    `.mcp.json`, `.idea`, `.vscode`, `.git/hooks` and `.gitmodules`, and `.git/config` through
    `allowGitConfig`.
  - Closed, as in Claude Code's sandbox: `.gitconfig` and the shell and ripgrep startup files.
- **Put what must stay closed to reads, whatever `allowRead` opens, in `credentials.files`**,
  never in `denyRead`, which holds only `/Users` and `/Volumes`. An `allowRead` entry at or inside
  a `denyRead` entry opens it again, while sandbox-runtime states a credential file's deny after
  every `allowRead` entry.
- **The developer adds to the policy in their own `~/.claude/settings.json`**, under Claude Code's
  own keys, and replaces it whole with `~/.config/claude-code-sandbox/policy.json`. A
  repository's sandbox lists add nothing, and nothing at all is read from a
  `.claude/settings.local.json`. Nothing the policy closes may be openable that way: a read deny
  goes in `credentials.files`, a write deny in `denyWrite`, and a port on localhost in
  `deniedLocalPorts`.
- **Where commands may write is one list**, the policy's `allowWrite`. Nothing is inferred from
  the folder a call starts in.
- **Writes that later run outside the sandbox are accepted.** A sandboxed command can write hooks,
  git's configuration, npm scripts and MCP servers. Add no protections for that.
- **The installed copy and the user's policy folder are closed to commands and to Claude's file
  tools** whatever a policy opens (`protectedPaths()` in `lib/host.ts`): their code and policy
  decide what the sandbox allows.
- **The Claude Code configuration folder is the session's**, `CLAUDE_CONFIG_DIR` or `~/.claude`:
  its `settings.json` adds to the policy, and Claude Code's own files in it are opened and closed
  in code (`claudeCodeFiles()` in `lib/policy.ts`), as Claude Code's own sandbox does for its
  folder. Each folder has a helper of its own, and a helper refuses a call from another folder.
  The sandbox takes no settings from a folder whose `settings.json` the policy alone lets commands
  write (`configDirProblem()`): `CLAUDE_CONFIG_DIR` comes from the environment, which a repository
  can reach.
- **Under another configuration folder, `~/.claude` is another account's** and closed to reads, as
  a `denyRead` entry, apart from what the session's folder links into it, directly or in `skills`
  (`linkedIntoDefault()` in `lib/host.ts`). Only a link to something strictly inside `~/.claude`
  counts: one to all of it would undo the closing, and one elsewhere is the policy's to decide. The
  policy's `~/.claude` entries move to the session's folder (`forConfigDir()`); the developer's
  settings do not, so they can open part of `~/.claude` again. Claude's tools write the files the
  folder links, as they write the default folder's own in a session of its own.

## The guard and the file check

- **`bin/claude-sandbox-guard` is a fault detector, not a defence.** It stops Claude's shell when
  the setup is broken, and it does not have to hold against a command that rewrites hooks or
  settings on purpose. Do not go back to matching each call by its text to confirm it: Claude Code
  rewrites some commands, and a miss stopped sessions. The pass for `dangerouslyDisableSandbox`
  does match by text, but a miss there only keeps a call in the sandbox.
- **`bin/claude-sandbox-file-check` is part of what the sandbox allows**, not a fault detector, so
  keep it out of the guard. It decides from the policy alone and refuses a call it cannot check.
  Keep it simple: it checks the one absolute path a tool names, as given, and expands, joins and
  parses nothing of the tool's input.
- **The file check may refuse more than the sandbox, never less.** A finding where it lets a tool
  reach what the sandbox closes to commands is fixed. A finding where it only refuses more, for a
  shape of policy entry the shipped policy does not have, is left as it is.

## Workflow

- Conventional commits (`feat:`, `fix:`, `chore(deps):`, `ci:`, `build:`, `docs:`, `test:`), one
  commit per concern, directly on `main`.
- Only push, tag, publish or edit GitHub releases when asked.
- Commit messages must be accurate. If one turns out to be wrong before it is pushed, reword it,
  replaying the commits and checking that the tree is unchanged. Never rewrite pushed history.
- A change to the policy or to `extra-rules.sb` updates the README section that explains it, in
  the same commit.

## Testing

- `npm test` runs types, lint, the unit tests and the shell suites, anywhere. CI runs it on Ubuntu
  and macOS, with shellcheck.
- `npm run test:sandbox` and `npm run test:install` apply Seatbelt, so they must run on a Mac
  outside any sandbox, Claude Code's included. Run both before a release, and on every change to
  `lib/daemon.ts`, `lib/policy.ts`, `policy/` or `install.sh`.
- The suites need bash 5. They give the helper a socket, a policy and developer settings of their
  own, and never touch the developer's running helper.
- An installed copy ignores `CC_SANDBOX_SOCKET`, `CC_SANDBOX_DAEMON`, `CC_SANDBOX_POLICY` and
  `CC_SANDBOX_USER_SETTINGS`, since a repository's settings could set them too. Keep it that way
  for any new test variable that could move what the sandbox reads.
- A Unix socket path holds at most 104 bytes on macOS. The suites' homes under `$TMPDIR` leave
  little room, so keep the socket's folder name short.

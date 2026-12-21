# claude-code-sandbox

A Seatbelt sandbox for Claude Code on macOS that replaces Claude Code's built-in one, built on
`@anthropic-ai/sandbox-runtime`. Read `README.md` first: how the prefix, the helper, the guard
and the file check work, how the configuration is read from Claude Code's settings layers, and
what it depends on.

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
- **Stay close to sandbox-runtime.** Let it draw the profile, its own protections and the
  configuration's denies. Use its options, such as `allowGitConfig`, before a rule of our own, and
  add to what it does rather than redo it.
- **Keep the package minimal.** Write no code for what sandbox-runtime or Claude Code already do,
  nor for a case no one has run into.
- **The configuration is Claude Code's own settings.** The sandbox reads the `sandbox` blocks of
  the files Claude Code reads, merged as Claude Code merges them, with Claude Code's limits on
  scopes and its managed locks (`mergeLayers()` in `lib/settings.ts`). Its own keys are
  `network.deniedLocalPorts`, `seatbelt.presets` and `seatbelt.rules`, which Claude Code ignores.
  Add a key of our own only for what Claude Code's keys cannot say. The README's comparison with
  Claude Code's sandbox lists every difference in behaviour.
- **No configuration ships with it, and none is required.** What sandbox-runtime does of its own
  is the baseline, and everything else comes from the settings layers. A configuration without a
  `denyRead` runs, with a warning at session start (`openReadsWarning()`): one that only limits the
  network is a configuration too. Warn rather than refuse for what the developer may have chosen.
  The helper and the file check do refuse on a file they cannot read or use rather than skip it,
  since a skipped file's denies would be lost. The examples in `examples/` are documentation, read
  by nothing but the tests.
- **Keep fixes only this sandbox can express, as presets.** Supporting what Claude Code's sandbox
  cannot is why this one exists. Each preset in `lib/presets.ts` says which public tool needs it,
  and none is on unless a layer names it.
- **Rely as little as possible on internals**, of sandbox-runtime or of Claude Code. Where one
  cannot be avoided, the README names it, and something catches a change: a test where a test can
  see it, as `test:sandbox` does for the profile text `injectRules` looks for, or otherwise the
  guard's check after each call. Claude Code behaviour the design rests on, such as which settings
  files a session applies, is measured in a real session, and the README says on which version.

Hold every change against these:

- **Protect credentials, identities and what they reach**: the read denies, the credential
  variables and the network allowlist.
- **Open of sandbox-runtime's own protections only what developers need**, through presets, and
  keep the rest closed: `.gitconfig` and the shell and ripgrep startup files stay closed, as in
  Claude Code's sandbox.
- **A credential file goes in `credentials.files`, never only in `denyRead`.** An `allowRead`
  entry at or inside a `denyRead` entry opens it again, while sandbox-runtime, and the helper after
  the presets and raw rules, state a credential file's deny after every `allowRead` entry. The
  examples keep `denyRead` for `/Users` and `/Volumes`.
- **A repository configures the sandbox in its own `.claude` settings**, which count only once
  Claude Code's own record trusts the project (`trustedBy()`), so that the developer has seen the
  trust dialog for it. `claude -p` shows none and records none, and applied a project's settings
  without a record in a session started at the repository's root (measured on 2.1.353). The
  project's two settings files, and those of the repository a call starts in, are closed to
  commands and to Claude's file tools whatever a configuration opens (`closeWrites` in
  `lib/policy.ts`), so only the developer changes what the sandbox allows. The closing is by path,
  so the project's `.claude` and both files must be real, not links (`linkedProjectSettings()` in
  `lib/host.ts`).
- **Where commands may write is the configuration's `allowWrite`.** Nothing is inferred from the
  folder a call starts in.
- **Writes that later run outside the sandbox are accepted.** A sandboxed command can write hooks,
  git's configuration, npm scripts and MCP servers. Add no protections for that. The project's
  settings files are the one exception, because they decide what the sandbox itself allows.
- **The installed copy and the helpers' folder are closed to commands and to Claude's file tools**
  whatever a configuration opens (`protectedPaths()` in `lib/host.ts`): their code and sockets
  decide what the sandbox allows.
- **A call belongs to one project**: `CC_SANDBOX_PROJECT`, which `claude-sandbox enable` sets, or
  the repository the call starts in. Each project of each configuration folder has a helper of its
  own, and a helper refuses a call from another.
- **The Claude Code configuration folder is the session's**, `CLAUDE_CONFIG_DIR` or `~/.claude`:
  its `settings.json` is the user layer, its `.claude.json` the trust record, and Claude Code's own
  files in it are opened and closed in code (`claudeCodeFiles()` in `lib/policy.ts`), as Claude
  Code's own sandbox does for its folder. The sandbox takes no settings from a folder whose
  `settings.json` commands could write, judged with and without that file's own entries
  (`configDirProblem()`): `CLAUDE_CONFIG_DIR` comes from the environment, which a repository can
  reach.
- **Under another configuration folder, `~/.claude` is another account's** and closed to reads, as
  a `denyRead` entry, apart from what the session's folder links into it, directly or in `skills`
  (`linkedIntoDefault()` in `lib/host.ts`). Only a link to something strictly inside `~/.claude`
  counts: one to all of it would undo the closing, and one elsewhere is the configuration's to
  decide. An `allowRead` entry can open part of `~/.claude` again. Claude's tools write the files
  the folder links, as they write the default folder's own in a session of its own.

## The guard and the file check

- **`bin/claude-sandbox-guard` is a fault detector, not a defence.** It stops Claude's shell when
  the setup is broken, and it does not have to hold against a command that rewrites hooks or
  settings on purpose. Do not go back to matching each call by its text to confirm it: Claude Code
  rewrites some commands, and a miss stopped sessions. The pass for `dangerouslyDisableSandbox`
  does match by text, but a miss there only keeps a call in the sandbox.
- **`bin/claude-sandbox-file-check` is part of what the sandbox allows**, not a fault detector, so
  keep it out of the guard. It decides from the settings layers alone and refuses a call it cannot
  check.
  Keep it simple: it checks the one absolute path a tool names, as given, and expands, joins and
  parses nothing of the tool's input.
- **The file check may refuse more than the sandbox, never less.** A finding where it lets a tool
  reach what the sandbox closes to commands is fixed. A finding where it only refuses more, for a
  shape of entry no example has, is left as it is.

## Workflow

- Conventional commits (`feat:`, `fix:`, `chore(deps):`, `ci:`, `build:`, `docs:`, `test:`), one
  commit per concern, directly on `main`.
- Only push, tag, publish or edit GitHub releases when asked.
- Commit messages must be accurate. If one turns out to be wrong before it is pushed, reword it,
  replaying the commits and checking that the tree is unchanged. Never rewrite pushed history.
- A change to a preset, the merge rules or an example updates the README section that explains
  it, in the same commit.

## Testing

- `npm test` runs types, lint, the unit tests and the shell suites, anywhere. CI runs it on Ubuntu
  and macOS, with shellcheck.
- `npm run test:sandbox` and `npm run test:install` apply Seatbelt, so they must run on a Mac
  outside any sandbox, Claude Code's included. Run both before a release, and on every change to
  `lib/daemon.ts`, `lib/policy.ts`, `lib/settings.ts`, `lib/presets.ts`, `examples/` or
  `install.sh`.
- The suites need bash 5. They give the helper a socket, managed and user settings and a trust
  record of their own, and never touch the developer's running helpers.
- An installed copy ignores `CC_SANDBOX_SOCKET`, `CC_SANDBOX_DAEMON`, `CC_SANDBOX_USER_SETTINGS`,
  `CC_SANDBOX_MANAGED_DIR` and `CC_SANDBOX_CLAUDE_JSON`, since a repository's settings could set
  them too. Keep it that way
  for any new test variable that could move what the sandbox reads.
- A Unix socket path holds at most 104 bytes on macOS. The suites' homes under `$TMPDIR` leave
  little room, so keep the socket's folder name short.

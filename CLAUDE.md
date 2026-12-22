# claude-code-sandbox

A Seatbelt sandbox for Claude Code on macOS that replaces Claude Code's built-in one, built on
`@anthropic-ai/sandbox-runtime`. Read `README.md` first: how the prefix, the helper, the guard
and the file check work, how the configuration is read from Claude Code's settings layers, and
what it depends on.

If `NOTES.local.md` exists, read it too. It holds the developer's own notes on this project, which
git ignores: nothing from it goes into a file that is checked in, a commit message, a release or an
issue.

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
  `minimumVersion`, `network.deniedLocalPorts` and `seatbelt.profiles`, which Claude Code ignores.
  Add a key of our own only for what Claude Code's keys cannot say. The README's comparison with
  Claude Code's sandbox lists every difference in behaviour.
- **No configuration ships with it, and none is required.** What sandbox-runtime does of its own
  is the baseline, and everything else comes from the settings layers. A configuration without a
  `denyRead` runs, with a warning at session start (`openReadsWarning()`): one that only limits the
  network is a configuration too. Warn rather than refuse for what the developer may have chosen.
  The helper and the file check do refuse on a file they cannot read or use rather than skip it,
  since a skipped file's denies would be lost. The examples in `examples/` are documentation, read
  by nothing but the tests.
- **Seatbelt rules come from the developer's profiles.** Supporting what Claude Code's sandbox
  cannot is why this one exists, and the developer writes it, in the files `seatbelt.profiles`
  names. The sandbox applies no rule of its own beyond its own protections. `examples/seatbelt`
  keeps each opening measured against a public tool, saying which tool needs it, for developers to
  copy, and the Seatbelt suite runs them.
- **Rely as little as possible on internals**, of sandbox-runtime or of Claude Code. Where one
  cannot be avoided, the README names it, and something catches a change: a test where a test can
  see it, as `test:sandbox` does for the profile text `injectRules` looks for, or otherwise the
  guard's check after each call. Claude Code behaviour the design rests on, such as which settings
  files a session applies, is measured in a real session, and the README says on which version.

Hold every change against these:

- **The sandbox's own protections protect only the sandbox itself, and its own openings serve
  only Claude Code's own features.** What it closes of its own keeps the agent from changing the
  sandbox: its installed copy, the helpers' sockets, the files its configuration is read from, the
  files that switch it on or rank above them, and Claude Code's record of trusted projects. What it
  opens of its own is what Claude Code's features need to work whatever the configuration closes
  (`claudeCodeNeeds()` in `lib/policy.ts`, `OWN_FOLDERS` in `lib/file-check.ts`, the scratchpad
  and the call's cwd file), with the secrets in the configuration folder closed again, so that the
  opening exposes no login. Everything else is the developer's to configure: the sandbox does not
  assume what it is used for.
- **The configuration means what it says.** The helper states the configuration's write denies
  again after sandbox-runtime's rules, which would let a file they name be created in an
  `allowWrite` root, and before the profiles, which have the last word but for the sandbox's own
  protections (`extraRules()` in `lib/policy.ts`). Leave sandbox-runtime's own protections as they
  are: `allowGitConfig` is not passed on, so only a profile opens `.git/config`.
- **The examples protect credentials, identities and what they reach**: the read denies, the
  credential variables and the network allowlist. In them a credential file goes in
  `credentials.files`, never only in `denyRead`: an `allowRead` entry at or inside a `denyRead`
  entry opens it again, while sandbox-runtime states a credential file's deny after every
  `allowRead` entry.
- **A profile names every write operation it means.** Seatbelt lets a rule naming an operation
  outrank one naming a wildcard of it, and sandbox-runtime allows `file-write-create` and
  `file-write-unlink` in every write root by name, so `WRITE_OPERATIONS` names all three, and so do
  the examples.
- **The profiles the configuration names are the sandbox's configuration**: closed to writes as
  the settings files are, refused when missing or a link (`readProfile()` in `lib/host.ts`), and
  tried under Seatbelt whenever they change, with a last rule, the sentinel, that shows whether a
  profile kept the rules after it from applying, and a write to one of the sandbox's own files that
  must fail (`probe()` in `lib/daemon.ts`).
- **After the profiles, the sandbox's own files are closed by every write operation's name**
  (`ALL_WRITE_OPERATIONS`), since a profile could allow any one by name, **and the folders above
  them to being moved or replaced**, since a folder moved into place would bring other files to the
  closed paths. Test a new protection against a profile that opens everything, as `test:sandbox`
  does.
- **A repository configures the sandbox in its own `.claude` settings**, which count only once
  Claude Code's own record trusts the project (`trustedBy()`), so that the developer has seen the
  trust dialog for it. `claude -p` shows none and records none, and applied a project's settings
  without a record in a session started at the repository's root (measured on 2.1.353). The
  project's two settings files, and those of the repository a call starts in, are closed to
  commands and to Claude's file tools whatever a configuration opens (`closeWrites` in
  `lib/policy.ts`), so only the developer changes what the sandbox allows. The closing is by path,
  so the project's `.claude` and both files must be real, not links (`linkedProjectSettings()` in
  `lib/host.ts`).
- **The project is open by default, and only the project.** A trusted project, its main checkout
  and its worktrees are read and written without an entry (`projectFolders()` in `lib/host.ts`),
  never the home folder or the configuration folder. A worktree counts only when its own `.git`
  file confirms git's entry, which a command can forge. Nothing is inferred from the folder a call
  starts in: the rest is the configuration's `allowWrite`.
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
  its `settings.json` is the user layer and its `.claude.json` the trust record, and those, with
  `remote-settings.json` and `~/.claude.json`, are closed to writes (`configFolderFiles()` in
  `lib/policy.ts`). Under another folder, what it links into `~/.claude` is read through the links
  (`linkedIntoDefault()` in `lib/host.ts`), its `ide` link apart; the rest of `~/.claude` is the
  configuration's. The sandbox takes no settings from a folder whose `settings.json` commands could
  write, judged with and without that file's own entries (`configDirProblem()`):
  `CLAUDE_CONFIG_DIR` comes from the environment, which a repository can reach.

## The guard and the file check

- **`bin/claude-sandbox-guard` is a fault detector, not a defence.** It stops Claude's shell when
  the setup is broken, and it does not have to hold against a command that rewrites hooks or
  settings on purpose. Do not go back to matching each call by its text to confirm it: Claude Code
  rewrites some commands, and a miss stopped sessions. The pass for `dangerouslyDisableSandbox`
  does match by text, but a miss there only keeps a call in the sandbox.
- **`bin/claude-sandbox-file-check` is part of what the sandbox allows**, not a fault detector, so
  keep it out of the guard. It decides from the settings layers alone, reads no Seatbelt profile,
  and refuses a call it cannot check. Keep it simple: it checks the one absolute path a tool names,
  as given, and expands, joins and parses nothing of the tool's input.
- **The file check may refuse more than the sandbox, never less, by the settings keys.** What a
  Seatbelt profile closes is the one exception, and the README says to close a path to both with
  the settings keys. A finding where it lets a tool reach what the settings close to commands is
  fixed. A finding where it only refuses more, for a shape of entry no example has, is left as it
  is.

## Workflow

- Conventional commits (`feat:`, `fix:`, `chore(deps):`, `ci:`, `build:`, `docs:`, `test:`), one
  commit per concern, directly on `main`.
- Only push, tag, publish or edit GitHub releases when asked.
- Commit messages must be accurate. If one turns out to be wrong before it is pushed, reword it,
  replaying the commits and checking that the tree is unchanged. Never rewrite pushed history.
- A change to an example profile, the merge rules or an example updates the README section that
  explains it, in the same commit.
- **A release** bumps `version` in `package.json` and `package-lock.json`, runs all three suites on a
  Mac, and is a GitHub release at the tag `v<version>`, which CI checks. `claude-sandbox update`, the
  notice and `sandbox.minimumVersion` compare that version, so it is three numbers and nothing else.

## Testing

- `npm test` runs types, lint, the unit tests and the shell suites, anywhere. CI runs it on Ubuntu
  and macOS, with shellcheck.
- `npm run test:sandbox` and `npm run test:install` apply Seatbelt, so they must run on a Mac
  outside any sandbox, Claude Code's included. Run both before a release, and on every change to
  `lib/daemon.ts`, `lib/policy.ts`, `lib/settings.ts`, `examples/` or
  `install.sh`.
- The suites need bash 5. They give the helper a socket, managed and user settings and a trust
  record of their own, and never touch the developer's running helpers.
- An installed copy ignores `CC_SANDBOX_SOCKET`, `CC_SANDBOX_DAEMON`, `CC_SANDBOX_USER_SETTINGS`,
  `CC_SANDBOX_MANAGED_DIR`, `CC_SANDBOX_CLAUDE_JSON` and `CC_SANDBOX_UPDATE_FILE`, since a
  repository's settings could set them too. Keep it that way for any new test variable that could
  move what the sandbox reads.
- A Unix socket path holds at most 104 bytes on macOS. The suites' homes under `$TMPDIR` leave
  little room, so keep the socket's folder name short.

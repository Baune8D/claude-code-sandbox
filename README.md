# claude-code-sandbox

[![CI](https://github.com/Baune8D/claude-code-sandbox/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Baune8D/claude-code-sandbox/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Baune8D/claude-code-sandbox)](https://github.com/Baune8D/claude-code-sandbox/blob/main/LICENSE)

A Seatbelt sandbox for Claude Code on macOS that takes the place of Claude Code's built-in one.
It is built on the same library, Anthropic's
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime), and reads a policy in the
same shape as Claude Code's `sandbox` settings. It differs in three ways:

- **It can open what Claude Code's settings have no key for.** That covers System V semaphores
  (lmdb, and with it Angular's build cache), sysctl reads, stopping a dev server an earlier call
  started, `/bin/ps`, the folder listings .NET needs, Chromium's and Electron's Mach services for
  Playwright and Cypress, and writing `.idea`, `.vscode`, `.git/hooks`, `.gitmodules` and all of
  `.claude` in a checkout.
- **It holds Claude's file tools to the same policy.** Read, Grep and Glob may read what a
  sandboxed command may read, and Edit, Write and NotebookEdit may write what it may write.
- **It can close ports on localhost.** It closes them both to a command's own connections and to
  the filtering proxy, for local servers that take calls without a password, such as an IDE's MCP
  server.

Everything else behaves like Claude Code's own sandbox. That includes the network allowlist,
the credential denies, `excludedCommands`, and the Bash tool's `dangerouslyDisableSandbox`
parameter, which runs a call outside the sandbox after you approve it.

> **Status:** a prototype. It relies on Claude Code and sandbox-runtime internals that change
> between versions, see [What it depends on](#what-it-depends-on). It runs on macOS on Apple
> Silicon only.

## Contents

- [How it works](#how-it-works)
- [Requirements](#requirements)
- [Installing](#installing)
- [Switching it on](#switching-it-on)
- [The policy](#the-policy)
- [Leaving the sandbox](#leaving-the-sandbox)
- [The guard](#the-guard)
- [The file check](#the-file-check)
- [Compared with Claude Code's sandbox](#compared-with-claude-codes-sandbox)
- [What it protects, and what it does not](#what-it-protects-and-what-it-does-not)
- [What it depends on](#what-it-depends-on)
- [Development](#development)
- [License](#license)

## How it works

Claude Code's own sandbox is switched off (`sandbox.enabled: false`), and
`CLAUDE_CODE_SHELL_PREFIX` points at `bin/claude-sandbox-prefix`. Claude Code then runs every
Bash-tool call, shell-form hook and stdio MCP server launch as
`claude-sandbox-prefix <command string>`:

- **Hooks and MCP servers** run as they would without a prefix. Claude Code never sandboxed them.
- **Bash-tool calls** go to the sandbox helper, `lib/daemon.ts`, a long-lived process the prefix
  asks over a Unix socket how to run each call. The helper builds a sandbox-runtime configuration
  from the policy, adds its own Seatbelt rules (`policy/extra-rules.sb` and a few generated ones)
  to the generated profile, and replies with the `sandbox-exec` command to run. The prefix runs it
  in its own place. Commands go through sandbox-runtime's filtering proxy, which lives as long as
  the helper.
- **Three kinds of call run outside the sandbox**, as they do under Claude Code's own sandbox: a
  call the model sent with `dangerouslyDisableSandbox`, a simple command that an
  `excludedCommands` entry names, and a call whose first word is `nosandbox`. See
  [Leaving the sandbox](#leaving-the-sandbox).

Three hooks complete it:

- `bin/claude-sandbox-guard` stops Claude's Bash and Monitor calls while the sandbox is not
  working, as `sandbox.failIfUnavailable` does. See [The guard](#the-guard).
- `bin/claude-sandbox-file-check` holds Claude's file tools to the policy. See
  [The file check](#the-file-check).
- `hooks/session-context.sh`, a SessionStart hook, tells the model about the sandbox, since Claude
  Code's system prompt no longer does with its own sandbox off. It covers where commands may read
  and write, read from the policy itself, and how a call leaves the sandbox. It also puts
  `nosandbox` on `PATH` for your own `!` commands.

### The helper

The first Bash call starts the helper in a session of its own, so that it outlives that call, and
every later call reuses it. Calls that arrive at the same moment start only one helper between
them. The helper exits, and the next call starts a new one, in four cases:

- its own code or `extra-rules.sb` changes, as an update does;
- the policy's network, credential or Apple Events settings change;
- another helper takes its socket;
- its proxy's DNS lookups stall, see below.

The rest of the policy is read again on every call.

Each Claude Code configuration folder gets a helper of its own, see
[Several accounts](#several-accounts). The socket is `~/.cache/claude-sandbox/<checksum>.sock`, named
after the folder, created 0600 in a folder created 0700. The prefix refuses a folder that is a link
or is not yours. Every profile denies sandboxed commands
writes to that folder, and the helper refuses every call when an `allowUnixSockets` entry would let
a command connect to its socket. A command that could plant or reach the socket would decide what
runs outside the sandbox. When no helper can be reached, the prefix runs nothing and exits 126.

The helper also refuses every call when the policy lacks the shape it reads, such as
`sandbox.filesystem.denyRead` and `sandbox.network.allowedDomains`. sandbox-runtime reads
everything it is not told to deny, so a policy it misread would give a sandbox without its read
denies.

sandbox-runtime's proxy looks up each allowed domain with Node's `dns.lookup`, on libuv's thread
pool. A lookup stays queued after the connection that asked for it is gone, so enough slow lookups
can hold up every later connection to an allowed domain. The helper addresses this in two ways:

- It runs with 64 threads instead of 4, unless `UV_THREADPOOL_SIZE` is set.
- It looks up `localhost` every 10 seconds in the same queue. When that lookup has not come back
  after 60 seconds, it removes its socket and ends itself. The next call starts a fresh helper with
  an empty queue, and a process still running under the old proxy loses its network until it is
  restarted.

Commands get `/private/tmp/cc-sandbox-<uid>` as their `TMPDIR`. The helper creates it, since
sandbox-runtime sets the variable but leaves creating the folder to its caller.

## Requirements

- macOS on Apple Silicon.
- bash 5 found first on the `PATH` that Claude Code runs under (`brew install bash`). The prefix
  and the guard refuse to run under Apple's bash 3.2.
- `/usr/bin/jq` and `/usr/bin/curl`, which macOS 15 and later ship. The prefix and the guard run
  these two by path, never whichever ones a folder on `PATH` offers.

The installer brings its own Node, pinned and checked against a checksum, and the
sandbox-runtime version `package-lock.json` pins.

## Installing

```sh
curl -fsSL https://raw.githubusercontent.com/Baune8D/claude-code-sandbox/main/install.sh | sh
```

This installs the newest release into `~/.local/share/claude-code-sandbox`. Run it again to
update. `| sh -s <ref>` installs a branch, tag or commit instead. `CC_SANDBOX_INSTALL_DIR`
installs elsewhere, and `CC_SANDBOX_INSTALL_SOURCE=<checkout>` installs from a local checkout:

```sh
CC_SANDBOX_INSTALL_SOURCE="$PWD" sh install.sh
```

An update builds the new copy beside the old one and swaps them with a rename. If anything fails,
or the update is stopped between the two renames, the old copy is put back. A helper still running
from the old copy notices that its files changed and gives way at the next call.

The installer writes `claude-settings.json` into the installed copy: the settings that switch
the sandbox on, with this copy's absolute paths filled in. Claude Code expands nothing in
`CLAUDE_CODE_SHELL_PREFIX`, `~` and `$HOME` included, so those paths cannot be written by hand
once for every machine.

## Switching it on

Add `claude-settings.json` to your Claude Code settings in one of the three ways below. It sets:

- `env.CLAUDE_CODE_SHELL_PREFIX` to the prefix;
- `sandbox.enabled: false`, so that Claude Code's own sandbox does not try to start inside this
  one, which macOS refuses;
- the guard's and the file check's hooks, in exec form, so that they run without the prefix and
  can report one that is broken, and the session hook, as a shell command;
- `disableAllHooks: false`, so that from a level above a repository's settings, a repository
  cannot switch the guard and the file check off;
- the ask rules `Bash(dangerouslyDisableSandbox:true)` and `Bash(nosandbox *)`, so that Claude
  Code asks you before either way out of the sandbox, in auto mode too;
- `Edit` denies on the installed copy and on `~/.config/claude-code-sandbox`. The file check
  already closes both. The denies keep them closed if the file check is missing, since Claude Code
  lets a call through when its hook cannot run.

It adds no `allow` rule. In auto mode, Claude Code's classifier still decides every Bash call, as
it does without a sandbox. The sandbox only limits what an approved command can reach.

| Way | Who it reaches | A repository's settings can undo it |
| --- | --- | --- |
| [Managed settings](#as-managed-settings) | Every account on the Mac | No |
| [`--settings`](#with---settings) | The sessions started with it | No (measured) |
| [User settings](#as-user-settings) | One account | Yes |

### As managed settings

```sh
sudo mkdir -p "/Library/Application Support/ClaudeCode/managed-settings.d"
sudo cp ~/.local/share/claude-code-sandbox/claude-settings.json \
  "/Library/Application Support/ClaudeCode/managed-settings.d/claude-code-sandbox.json"
```

Managed settings take precedence over every other settings file, so a repository cannot undo
the sandbox. Per Claude Code's documentation, drop-in files in `managed-settings.d` merge with
`managed-settings.json`: lists are joined, and nested blocks such as `env` merge key by key. The
drop-in route is taken from the documentation and has not been measured yet. It reaches every
account on the Mac.

If your organization delivers server-managed settings from claude.ai, Claude Code takes each key
from the first managed source that has it, the server's first. `env` is the exception: it is
merged variable by variable across all managed sources. The prefix then still arrives, but if the
server's settings carry `hooks`, the guard's hooks may not. Check with whoever administers them,
or use user settings instead.

To switch it off, delete the file.

### With `--settings`

```sh
claude --settings ~/.local/share/claude-code-sandbox/claude-settings.json
```

Settings given on the command line rank above a repository's `.claude/settings.json` and
`.claude/settings.local.json`, below managed settings only. Measured in `claude -p` sessions whose
repository set `env.CLAUDE_CODE_SHELL_PREFIX`, `disableAllHooks: true` and `sandbox.enabled: true`,
once in each of the two files:
- the repository's other settings applied;
- its commands still ran in this sandbox, through this prefix;
- the session hook, the guard and the file check ran;
- Claude Code's own sandbox stayed off.

It takes `disableAllHooks: false` in `claude-settings.json` for the hooks to hold.

It protects only the sessions started with it. A session of the same account started another way,
such as with `CLAUDE_CONFIG_DIR` set by hand past a wrapper that would add it, runs without the
sandbox, and nothing says so.

Pass it from whatever starts `claude`: an alias, or a wrapper first on `PATH` for tools that start
`claude` without a shell, as [claude-code-accounts](https://github.com/Baune8D/claude-code-accounts)
does, see [Several accounts](#several-accounts). Subcommands take it too: `claude --settings <file>
--version` and `claude --settings <file> mcp list` ran as without it. The file is outside every
settings layer, so nothing that writes settings files changes it.

To switch it off, stop passing it.

### As user settings

Merge `claude-settings.json` into `~/.claude/settings.json`. A plain `jq '.[0] * .[1]'` would
replace your own hook and permission lists rather than add to them. This keeps them:

```sh
cp ~/.claude/settings.json ~/.claude/settings.json.bak
jq -s '.[0] as $mine | .[1] as $sandbox
  | $mine * ($sandbox | del(.hooks, .permissions))
  | .permissions.ask = ((($mine.permissions.ask // []) + $sandbox.permissions.ask) | unique)
  | .permissions.deny = ((($mine.permissions.deny // []) + $sandbox.permissions.deny) | unique)
  | .hooks = reduce ($sandbox.hooks | keys[]) as $event ($mine.hooks // {};
      .[$event] = ((.[$event] // []) + $sandbox.hooks[$event]))' \
  ~/.claude/settings.json.bak ~/.local/share/claude-code-sandbox/claude-settings.json \
  > ~/.claude/settings.json
```

User settings rank below a repository's own `.claude/settings.json` and
`.claude/settings.local.json`. Per Claude Code's documentation (not measured here), once you trust
a folder its settings can do three things:

- **Override the prefix.** The guard then refuses every Bash call, so the session stops rather
  than leaks.
- **Set `disableAllHooks` along with it.** That turns off the guard as well, and commands run
  without a sandbox.
- **Set `sandbox.enabled: true`.** That switches Claude Code's own sandbox on inside this one.
  What happens then is not measured.

Sandboxed commands can write a checkout's `.claude` folder, so a command can loosen the next
session this way. That is within what this sandbox does not guard against, see
[What it protects, and what it does not](#what-it-protects-and-what-it-does-not), but it is easier
here than with managed settings or `--settings`, where a repository can do none of these. Your `ask` and `deny` rules
hold either way: Claude Code checks deny and ask rules from every settings file before any allow
rule.

A tool that rewrites the file can drop the merged entries. claude-code-accounts' `sync-settings`
is one: it replaces each list the base settings also have, hooks included, so use `--settings`
there.

To switch it off, remove the merged keys.

### Several accounts

A session runs under the Claude Code configuration folder `CLAUDE_CONFIG_DIR` names, or
`~/.claude`. Tools such as claude-code-accounts set it, so that each folder is one account. The
sandbox follows the folder of each session:

- **Settings:** the folder's `settings.json` is the developer settings that add to the policy, and
  a relative path in it starts from the folder.
- **Claude Code's own files:**
  - the folder is opened for reading, the shell snapshots Claude Code sources before every Bash
    call among it;
  - its `.claude.json`, which holds the account's login, and its `backups` are closed as
    credential files;
  - its `settings.json`, `remote-settings.json`, `.claude.json` and `plugins` are closed to writes;
  - its `jobs` is open for writing.
- **`~/.claude`, the default folder,** is another account's under any other folder. It is closed to
  reads, apart from what the folder links into it, directly or in its `skills` folder: an account
  that shares `CLAUDE.md`, `agents` and skills with the default one by links, as claude-code-accounts
  sets one up, keeps them readable, while the default account's transcripts, history and settings
  stay closed. What the policy says of `~/.claude` it says of the session's folder. In your own
  settings a path means what it says, so `allowRead: ["~/.claude/commands"]` there opens that part
  of the default folder again.
- **The file check:** Claude's tools may write the folder's plans, memory, `CLAUDE.md`, skills,
  agents and commands.
- **The helper:** each folder has a helper of its own, on a socket named after the folder. Two
  accounts' sessions neither share settings nor restart each other's proxy, and a helper refuses a
  call from another folder.

The sandbox takes no settings from a configuration folder that the policy lets sandboxed commands
write, such as one inside a checkout. A command could have written that folder's `settings.json`,
and its `excludedCommands` would decide what runs outside the sandbox. Such a session's Bash calls
and file tools are refused, with the reason.

With claude-code-accounts, pass the settings from its wrapper, and only for the accounts that
should run sandboxed, in the branch that picks their folder:

```sh
case "$CLAUDE_CONFIG_DIR" in
  "$HOME/.claude-personal" | "$HOME/.claude-client")
    exec "$HOME/.local/bin/claude" --settings "$HOME/.local/share/claude-code-sandbox/claude-settings.json" "$@" ;;
esac
exec "$HOME/.local/bin/claude" "$@"
```

Never pass it for an account whose managed settings set a `CLAUDE_CODE_SHELL_PREFIX` of their own.
Managed settings rank above the command line, so that prefix stays while this sandbox's hooks merge
in, and the guard refuses every Bash call, since the prefix is not the one next to it.

Put your own additions to the policy in the account's `settings.json`, under `sandbox`.
`sync-settings` keeps them as long as the base settings have no `sandbox` block of their own.

## The policy

`policy/settings.json` holds what the helper builds the sandbox from, in the shape of Claude
Code's `sandbox` settings: `filesystem`, `network`, `credentials`, `excludedCommands`,
`allowAppleEvents` and `enableWeakerNetworkIsolation`. Its `sandbox` block would work in Claude
Code's own settings with one change, since one key is this sandbox's own:
`network.deniedLocalPorts`, see [below](#closed-ports-on-localhost).

### What the shipped policy allows

- **Reading** is closed under `/Users` and `/Volumes` (`denyRead`), and `allowRead` opens again:
  - the folders code lives in: `~/Code`, `~/Developer`, `~/Projects` and `~/src`;
  - the caches and toolchains of common tools: npm, Cargo and rustup, Gradle and Maven, Go, .NET
    and NuGet, pyenv, uv, pip and Poetry, Composer, fnm, nvm, Volta, mise, Bun, rbenv, Xcode and the
    iOS simulators, Playwright and Cypress;
  - the configuration git, gh, Docker and SSH need: `~/.gitconfig`, `~/.config/git`'s config,
    attributes and ignore files, `~/.config/gh`, `~/.docker`, and `~/.ssh/config` and
    `~/.ssh/known_hosts`, but no private key;
  - `~/Library/Keychains`, and the session's Claude Code configuration folder, `~/.claude` unless
    `CLAUDE_CONFIG_DIR` names another, see [Several accounts](#several-accounts).
- **Writing** is open in the folders code lives in, the tool caches, `/tmp` and the per-user
  temporary folders. Below the folder a call starts in, the helper also opens what
  sandbox-runtime closes of its own and developers need, see
  [Compared with Claude Code's sandbox](#compared-with-claude-codes-sandbox).
- **Closed whatever else opens them:**
  - in `credentials.files`, so that no `allowRead` entry opens them:
    - cloud and cluster credentials: `~/.aws`, `~/.azure`, `~/.config/gcloud` and `~/.kube`;
    - git credential stores: `~/.git-credentials`, `~/.config/git/credentials` and `~/.netrc`;
    - publishing credentials that builds do not read: Cargo's `~/.cargo/credentials.toml` and
      Maven's `~/.m2/settings-security.xml`;
    - Terraform's `~/.terraform.d`, and shell histories;
    - Claude Code's login file `~/.claude.json`, and the configuration folder's login file and
      backups;
    - JetBrains IDEs' data sources, which can hold database passwords;
    - the simulators' app data;
  - in `denyWrite`, configuration that would change what runs outside the sandbox or with whose
    credentials: Claude Code's settings and plugins, git's and gh's configuration, `~/.ssh`,
    `~/.npmrc`, Gradle's init scripts and properties, Maven's and NuGet's settings, and Docker's
    `config.json`;
  - the credential variables `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN`, `HF_TOKEN` and the AWS keys,
    stripped from every command.
- **Network** reaches only the listed domains: GitHub, and the package registries of npm, Yarn,
  PyPI, crates.io, Go, Maven Central, Gradle, NuGet, RubyGems, Packagist and Docker Hub, plus the download
  hosts of Node, Playwright and Cypress. Unix sockets are open only under `/private/tmp` and to
  mDNSResponder, the system resolver. No SSH agent is reachable: macOS's own agent listens under
  `/private/var/run`, and 1Password's in its group container. Git over SSH and commit signing need
  yours added, see [Adding to it](#adding-to-it).

`~/.npmrc` is not opened, since it often holds a publish token. npm then uses the public registry
and ignores the file. If yours points npm at a private registry, add `~/.npmrc` to `allowRead` in
your own settings.

Some files that can hold secrets stay readable, because their tools read them on every run and
fail or misbehave without them. They are listed under
[What it protects, and what it does not](#what-it-protects-and-what-it-does-not).

Docker's socket is not opened. A command that can reach it can start a container that mounts any
folder of the host, so opening it gives the sandbox away. If you accept that, add your engine's
socket to `allowUnixSockets` in your own settings: `~/.orbstack/run/docker.sock` for OrbStack, or
`~/.docker/run/docker.sock` for Docker Desktop.

### Adding to it

Add entries in your own settings, the `settings.json` of the session's Claude Code configuration
folder (`~/.claude/settings.json` unless `CLAUDE_CONFIG_DIR` names another folder), under Claude
Code's own keys, so that the same file would serve Claude Code's sandbox:

```json
{
  "sandbox": {
    "filesystem": { "allowRead": ["~/work"], "allowWrite": ["~/work", "~/.warp/worktrees"] },
    "network": { "allowedDomains": ["npm.example.com"], "allowUnixSockets": ["~/.orbstack/run/docker.sock"] },
    "excludedCommands": ["docker compose *"]
  }
}
```

Two additions most setups need:

- **Git over SSH.** Add your agent's socket to `allowUnixSockets`: 1Password's is
  `~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock`, and `echo $SSH_AUTH_SOCK`
  shows another agent's. Add the public keys your `~/.ssh/config` names as `IdentityFile` to
  `allowRead`, since ssh reads them to pick the agent's key.
- **Commit signing with an SSH key file.** Git reads the file `user.signingkey` names, so add it,
  and its `.pub`, to `allowRead`. That gives sandboxed commands your signing key. Signing through
  an agent instead keeps the key out of their reach.

Rubygems are an example of a per-setup need: Bundler installs gems into the Ruby's own folder, such
as `~/.rbenv/versions`, which the policy keeps closed. Add that folder to `allowWrite`, or run
`bundle config set --local path vendor/bundle` to install them in the checkout.

The helper and the file check append each entry after the policy's, as Claude Code merges the
lists of its settings layers, and they read paths the way Claude Code reads paths in user
settings: `/` from the root, `~/` from the home folder, and anything else from the configuration
folder. A
filesystem entry counts from the next call. A network entry changes the proxy, so the next call
starts a new helper.

Three kinds of allow entry are left out: one that names the home folder or a folder above it, such
as `/` or `/Users`, and a bare `*`. Nothing the policy closes can be opened this way: `allowRead`
never opens a credential file, `denyWrite` wins over `allowWrite`, and the proxy checks
`deniedDomains` first.

Only your own settings file adds to the policy. Sandboxed commands can write every checkout's
`.claude` folder, so a repository's sandbox lists add nothing. A repository's `excludedCommands`
in its `.claude/settings.json` do count, as they do under Claude Code's own sandbox, since that
file shows in a diff. Nothing is read from a `.claude/settings.local.json`, which is gitignored
and which a sandboxed command could write unseen.

### Replacing it

To close something the shipped policy opens, put a whole policy of your own in
`~/.config/claude-code-sandbox/policy.json`. It replaces the shipped one. Start from a copy of
`policy/settings.json`. Your settings still add to it.

Neither sandboxed commands nor Claude's file tools can write that folder or the installed copy,
whatever a policy opens: the helper adds both to every profile's write denies. Both stay readable,
so that Claude can read the policy when you ask why something is closed. Edit them yourself,
outside Claude.

### Read denies and credential files

`denyRead` holds only `/Users` and `/Volumes`. Everything else that must stay closed to reads goes
in `credentials.files`, because the two lists differ in how far an `allowRead` entry reaches:

- An `allowRead` entry at or inside a `denyRead` entry opens that path again.
- sandbox-runtime states a credential file's deny again after every `allowRead` entry, so no
  `allowRead` entry opens it.

Write denies need no such care: `denyWrite` wins over `allowWrite` wherever they meet.

### Closed ports on localhost

`network.deniedLocalPorts` lists ports on localhost that commands may not reach. Use it for local
servers that take calls without a password, such as an IDE's MCP server, or a database proxy that
logs in with your identity. The helper closes each port twice:

- with a Seatbelt rule, for a command's own connections;
- with a `deniedDomains` entry for each spelling of loopback (`localhost`, `127.0.0.1`, `[::1]`,
  `0.0.0.0` and `[::]`), for the proxy. The proxy runs outside Seatbelt, and a command can send it
  a localhost address.

Every other port on localhost stays open to commands, through `allowLocalBinding`.

## Leaving the sandbox

- **`dangerouslyDisableSandbox`.** The model sets the Bash tool's parameter when a command fails
  because of a sandbox, which it is trained to do, and the ask rule makes Claude Code ask you
  first. The prefix never sees the flag, only the command string and the session's id. So the
  guard's pre-call hook, which does see it, gives the helper a pass for that session and that exact
  command text, and the first call that matches uses the pass up. A call that does not match stays
  in the sandbox: a text Claude Code changed on the way, a pass lost when the helper restarted, or
  a prompt left unanswered for over an hour. A flagged call left the sandbox in a real session on
  Claude Code 2.1.353.
- **`! nosandbox <command>`** is for your own `!` commands, which carry no flag and pass no hook,
  such as an interactive `gh auth login`. A `!` command gets no permission check, so it runs
  without a prompt. The helper cannot tell a `!` command from a Bash-tool call, so it honours
  `nosandbox` in both, and the ask rule is what keeps Claude's use of it behind a prompt. Anywhere
  but as a call's first word, as in `cd x; nosandbox y`, `nosandbox` is still in the sandbox, so it
  refuses with exit 126 rather than run its arguments there.
- **`excludedCommands`** in the policy, your settings or a repository's `.claude/settings.json`
  run a matching simple command outside the sandbox. A command with a glob, a brace, a `~` or a `$`
  is not simple here, which is stricter than Claude Code.

Your own `!` commands run in the sandbox too, where Claude Code's sandbox lets them out. The prefix
cannot tell them apart from Claude's calls.

## The guard

`bin/claude-sandbox-guard` runs as four hooks and checks two things: that
`CLAUDE_CODE_SHELL_PREFIX` is the prefix next to it, and that the helper, started if none answers,
would wrap a call in the hook's working directory.

- **Before a Bash or Monitor call**, a failed check refuses the call with exit 2 and the reason.
- **Before a prompt**, a failed check lets the prompt through and tells both you and Claude why,
  so that Claude can go on with its other tools.

Claude Code blocks only on exit 2, so the guard turns any other exit, a crash included, into a
refusal.

After each call, the guard asks the helper whether a call from that session reached it. A call
that did not is let through, since that is more often a call Claude Code refused before it
started a shell. The third such call in a row stops the session's Bash and Monitor calls, since
that is a Claude Code that no longer runs calls through the prefix. The refusal names the command
that lifts the stop, which only you can run:
`! nosandbox rm ~/.cache/claude-sandbox/tripped/<session>`.

The guard is a fault detector, not a defence. It does not have to hold against a command that
rewrites hooks or settings on purpose.

## The file check

`bin/claude-sandbox-file-check` is a PreToolUse hook on Read, Grep, Glob, Edit, MultiEdit, Write
and NotebookEdit. It decides from the policy alone, in a process of its own, so it does not depend
on a running helper. It allows:

- Read what a sandboxed command may read;
- Grep and Glob, a search of a folder that is readable and has nothing closed below it;
- Edit, Write and NotebookEdit what a sandboxed command may write, plus Claude Code's own folders,
  which commands only read: in the session's configuration folder, the plans, every project's auto
  memory, `CLAUDE.md`, and `skills`, `agents` and `commands`. Through a link there into
  `~/.claude`, as an account shares `CLAUDE.md` and `agents` with the default one, that is the
  linked file in `~/.claude`.

It checks the one absolute path a tool names, as given, and follows the links in it as the kernel
would. A path that is not absolute, or not in normal form (with `.` or `..` parts), is refused,
since a `..` after a link lands somewhere other than the same path with the `..` dropped. A call
it cannot check is refused.

It may refuse more than the sandbox, never less. The one exception is sandbox-runtime's own
protections below the folder a call starts in, such as `.zshrc`, which it does not repeat because
the package does not export them.

Claude Code's own `permissions.blockWritesOutsideWorkingDirectories` would bind the writing tools
to the working directories instead, but it also removes `EnterWorktree` and `ExitWorktree` from
the session.

## Compared with Claude Code's sandbox

Opened, where Claude Code's sandbox has no key for it:

- **System V semaphores and every sysctl read.** lmdb locks with semaphores, and some tools read
  sysctls before they start.
- **Signals that stop a process or check that it is there** (0, HUP, INT, KILL and TERM) to every
  process your account may signal, so that a command can stop a dev server an earlier call
  started. Every other signal still reaches only the call's own processes. Among those kept
  closed: SIGUSR1 opens a Node.js process's inspector, and SIGQUIT can make a JVM open an attach
  socket.
- **`/bin/ps`**, which starts outside the sandbox. It is setuid root, and macOS runs no setuid
  program inside a sandbox. It lives on the sealed system volume and only prints.
- **The listings of the home folder and of `~/Library/Application Support`**, not what is in them.
  .NET takes `UserProfile` and `LocalApplicationData` to be empty unless it can read those
  folders, and builds then fail.
- **Mach service registration for Chromium, Electron, Chrome and Chrome for Testing**, and Chrome's
  `SingletonSocket`, so that Playwright and Cypress can start browsers. A browser started inside
  the sandbox needs `--no-sandbox`, which Playwright passes itself, since macOS does not let a
  sandbox start inside another one.
- **Below the folder a call starts in**, when `allowWrite` opens it: `.idea`, `.vscode`,
  `.mcp.json`, `.claude/commands` and `.claude/agents`, `.git/hooks` and `.gitmodules`, and
  creating `.claude` and `.git`. sandbox-runtime closes these there of its own. `git init` and
  `git clone` copy sample hooks and stop without `.git/hooks`, and a clone with submodules stops
  without `.gitmodules`. The policy's write denies are stated again after these rules, so they stay
  closed.
- **`.git/config`**, through sandbox-runtime's own `allowGitConfig`, which Claude Code does not
  pass on. git writes it for `push -u`.
- **The jobs folder of the session's configuration folder**, where Claude Code restarts a background
  session from.

Closed, where Claude Code's sandbox leaves it open:

- **The folder a session starts in, unless `allowWrite` opens it.** Claude Code's sandbox writes
  wherever the session starts. Here a command reads what `allowRead` opens and writes what
  `allowWrite` opens, wherever the call starts.
- **A repository's own sandbox lists.** Only your own settings add to the policy.
- **The ports `deniedLocalPorts` names**, to commands and to the proxy alike.

Held to the sandbox, where Claude Code's sandbox leaves them out:

- **Claude's file tools**, through the file check.

Still closed in every checkout, as in Claude Code's sandbox:

- **`.gitconfig` and the shell and ripgrep startup files below the folder a call starts in.**
- **Removing or moving the folder a call starts in**, its `.git` or `.claude`, or a folder above
  it. So remove a worktree from a call that starts outside it. The session hook tells the model so.

Not done:

- **No `<sandbox_violations>` block after a failed command.** The model sees
  `Operation not permitted`.
- **Masked credentials are denied rather than masked.** sandbox-runtime takes a masked
  variable's stand-in from the helper's own environment, which every session shares, and denies a
  masked file only when it exists at the time of the call.
- **Claude Code's own internals are not closed.** Its sandbox closes some of them, such as
  `~/.claude/ide` and its daemon folders under `/private/tmp`. Add them to `denyRead` and
  `denyWrite` if you want them closed.

## What it protects, and what it does not

The sandbox is a guard rail, not containment. It keeps Claude away from your credentials, your
identities and what they reach, so that Claude does not query something sensitive just because
the access is there. It is not built against prompt injection or an agent that wants out, and it
has known ways out:

- **Files that later run outside the sandbox.** A sandboxed command can write git hooks and
  `.git/config`, npm scripts, a repository's `.claude` settings and hooks, and `.mcp.json`. All of
  these run outside the sandbox later. With [user settings](#as-user-settings), a repository's
  settings can also switch the sandbox off for the next session.
- **The environment of your other processes.** sandbox-runtime's profile lets a command read the
  arguments and environment of every process you run, Claude Code's included, through the
  `kern.procargs2` sysctl. A credential variable stripped from commands can still be read there.
- **Apple Events and Launch Services**, which `allowAppleEvents` opens so that `open` works. A
  command can drive other apps through them.
- **Secrets in files tools read on every run.** The shipped policy leaves these readable:
  - Gradle's `~/.gradle/gradle.properties`;
  - NuGet's `~/.nuget/NuGet/NuGet.Config`;
  - Maven's `~/.m2/settings.xml`;
  - Docker's `~/.docker/config.json`, which holds registry logins unless a `credsStore` is set;
  - gh's token, which gh keeps in the keychain or in `~/.config/gh/hosts.yml`. gh is meant to work
    in the sandbox, so its token is reachable there.

  If you keep secrets in any of these, move them into `credentials.files` in a policy of your own,
  see [Replacing it](#replacing-it).
- **Any Unix socket or Mach service you open.** Docker's socket, a terminal multiplexer's control
  socket and the clipboard all reach past the sandbox.

## What it depends on

Undocumented behaviour of Claude Code:

- The command string Claude Code hands the prefix. A Bash-tool call carries its text in
  `__CLAUDE_CC_COMMAND_TEXT`, or ends in `&& pwd -P >| <file>`.
  - A string with neither and without `CLAUDE_PROJECT_DIR`, which Claude Code gives hooks and MCP
    launches, is sandboxed too. So a change in Claude Code's format sandboxes rather than leaks.
  - A change it does not catch shows as the guard's stop after three calls.
- `CLAUDE_CODE_SESSION_ID` on Bash-tool calls, equal to the hooks' `session_id`.
- A PreToolUse hook's `tool_input` carrying `dangerouslyDisableSandbox`, and the hook's command
  matching the text the prefix gets. If either breaks, flagged calls stay in the sandbox.

Internals of sandbox-runtime:

- The profile text that `injectRules` appends to.
- The read order the file check repeats.
- `dns.lookup` in its proxy.
- The line that `lib/patch-sandbox-runtime.ts` patches, which carries upstream's open fix for its
  HTTPS tunnel cutting large downloads short
  ([#781](https://github.com/anthropics/sandbox-runtime/pull/781)). `npm install` and the
  installer fail once that line is not there exactly once, which means a release fixed it.

`npm run test:sandbox` catches changes to the sandbox-runtime internals. Nothing here catches
changes to the Claude Code behaviour short of a real session.

Not supported:

- **Intel Macs and other systems.** Seatbelt is macOS's, and the installer pins Node for Apple
  Silicon.
- **Claude Code's own sandbox inside this one.** macOS refuses to nest Seatbelt, which is why the
  settings switch it off.

## Development

```sh
npm ci
npm test               # types, lint, unit tests, and the prefix, guard, file check, nosandbox and session hook suites
npm run test:sandbox   # the whole chain under Seatbelt
npm run test:install   # install.sh and an installed copy, under Seatbelt
```

`npm test` runs anywhere. `test:sandbox` and `test:install` must run on a Mac outside any sandbox,
Claude Code's included, because Seatbelt cannot be applied from inside another one. `test:install`
downloads Node the first time.

The code is TypeScript that Node runs directly, since Node 22.18 and later strip types.
`tsconfig.json` allows only syntax that stripping can run (`erasableSyntaxOnly`).

| File | Purpose |
| --- | --- |
| `bin/claude-sandbox-prefix` | `CLAUDE_CODE_SHELL_PREFIX`: asks the helper how to run each Bash-tool call |
| `bin/claude-sandbox-guard` | The guard's hooks |
| `bin/claude-sandbox-file-check` | The file check's hook |
| `bin/nosandbox` | Runs your own `!` command outside the sandbox |
| `hooks/session-context.sh` | The SessionStart hook |
| `lib/daemon.ts` | The helper |
| `lib/policy.ts` | Turns the policy into sandbox-runtime's configuration and Seatbelt rules, and decides the file check |
| `lib/host.ts` | Reads the policy, your settings, git and resolved paths |
| `lib/command-text.ts` | Reads the model's command out of Claude Code's string |
| `lib/decide.ts` | Decides whether a call runs in the sandbox |
| `lib/file-check.ts` | The file check |
| `lib/describe.ts` | What the session hook says about the policy |
| `lib/daemon-process.ts` | Starts one helper between callers that start at once |
| `lib/helper-client.sh` | How the prefix and the guard reach the helper |
| `lib/patch-sandbox-runtime.ts` | Patches sandbox-runtime's HTTPS tunnel |
| `policy/settings.json` | The shipped policy |
| `policy/extra-rules.sb` | Seatbelt rules appended to every profile |

The prefix, the guard and the helper honour a few variables for the test suites, which an
installed copy ignores:

- `CC_SANDBOX_SOCKET` moves the socket.
- `CC_SANDBOX_DAEMON` names another helper.
- `CC_SANDBOX_POLICY` names another policy.
- `CC_SANDBOX_USER_SETTINGS` names another file in place of the configuration folder's
  `settings.json`.

Two more work everywhere:

- `CC_SANDBOX_LOG` names a file the helper logs each decision to.
- `CC_SANDBOX_IDLE_SECONDS` stops a helper that no call has reached for that long.

## License

[MIT](LICENSE). sandbox-runtime, which the installer downloads, is Anthropic's, under the Apache
License 2.0.

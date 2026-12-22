# claude-code-sandbox

[![CI](https://github.com/Baune8D/claude-code-sandbox/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Baune8D/claude-code-sandbox/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/github/license/Baune8D/claude-code-sandbox)](https://github.com/Baune8D/claude-code-sandbox/blob/main/LICENSE)

A Seatbelt sandbox for Claude Code on macOS that takes the place of Claude Code's built-in one.
It is built on the same library, Anthropic's
[sandbox-runtime](https://github.com/anthropics/sandbox-runtime), and reads its configuration
from the `sandbox` blocks of Claude Code's own settings files, merged as Claude Code merges them.
It differs in four ways:

- **A repository can configure it alone.** Switch it on for one repository and give it that
  repository's paths, domains and tools, in the repository's own `.claude` settings. Sandboxed
  commands and Claude's file tools cannot write those settings, so only you change them.
- **It takes Seatbelt rules of your own.** Seatbelt profiles you write, named in the settings, are
  appended to the profile, for what Claude Code's settings have no key for. `examples/seatbelt`
  has one for each opening measured against a tool that needed it: System V semaphores (lmdb, and
  with it Angular's build cache), sysctl reads, stopping a dev server an earlier call started,
  `/bin/ps`, the folder listings .NET needs, Chromium's and Electron's Mach services for Playwright
  and Cypress, and the parts of a checkout sandbox-runtime closes, such as `.git/hooks`.
- **It holds Claude's file tools to the same configuration.** Read, Grep and Glob may read what a
  sandboxed command may read, and Edit, Write and NotebookEdit may write what it may write.
- **It can close ports on localhost.** It closes them both to a command's own connections and to
  the filtering proxy, for local servers that take calls without a password, such as an IDE's MCP
  server.

No configuration ships with it. Without one, a command reads everything, writes only the project
and what Claude Code's own features need, and reaches no network. When no settings layer has a
`denyRead` entry, the session starts with a warning that commands can read every file your account
can. Everything else behaves like Claude Code's own sandbox. That includes the network allowlist,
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
- [Configuring it](#configuring-it)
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
  asks over a Unix socket how to run each call. The helper reads the settings layers, builds a
  sandbox-runtime configuration from them, appends the Seatbelt profiles they name to the generated
  profile, and replies with the `sandbox-exec` command to run. The prefix runs it in its own place.
  Commands go through sandbox-runtime's filtering proxy, which lives as long as the helper.
- **Three kinds of call run outside the sandbox**, as they do under Claude Code's own sandbox: a
  call the model sent with `dangerouslyDisableSandbox`, a simple command that an
  `excludedCommands` entry names, and a call whose first word is `nosandbox`. See
  [Leaving the sandbox](#leaving-the-sandbox).

Three hooks complete it:

- `bin/claude-sandbox-guard` stops Claude's Bash and Monitor calls while the sandbox is not
  working, as `sandbox.failIfUnavailable` does. See [The guard](#the-guard).
- `bin/claude-sandbox-file-check` holds Claude's file tools to the configuration. See
  [The file check](#the-file-check).
- `hooks/session-context.sh`, a SessionStart hook, tells the model about the sandbox, since Claude
  Code's system prompt no longer does with its own sandbox off. It covers where commands may read
  and write, read from the configuration itself, how a call leaves the sandbox, why the sandbox
  refuses, when it does, and its warnings, which it also shows you as the session starts. It also
  puts `nosandbox` on `PATH` for your own `!` commands.

### The project

Every call belongs to a project: the folder whose `.claude` settings count. When the sandbox is
switched on with `claude-sandbox enable`, that is the repository it was switched on for, which
`CC_SANDBOX_PROJECT` names, wherever a call starts, in a nested repository or a submodule too.
Otherwise it is the repository a call starts in, or that folder outside one.

### The helper

The first Bash call starts the helper in a session of its own, so that it outlives that call, and
every later call reuses it. Calls that arrive at the same moment start only one helper between
them. The helper reads the settings again on every call:

- A change to the filesystem lists counts from the next call.
- A change to the network lists, credentials or Apple Events is swapped into sandbox-runtime and
  its proxy with `updateConfig`. The proxy reads it at its next connection, so a process already
  running keeps the connections it has.
- A change to a Seatbelt profile is tried once, by running a command under the new profile, see
  [Seatbelt profiles](#seatbelt-profiles).

The helper exits, and the next call starts a new one, in three cases:

- its own code changes, as an update does;
- another helper takes its socket;
- its proxy's DNS lookups stall, see below.

Otherwise it keeps running, unless `CC_SANDBOX_IDLE_SECONDS` is set and no call reaches it for
that long.

Each project of each Claude Code configuration folder gets a helper of its own, see
[Several accounts](#several-accounts). The socket is `~/.cache/claude-sandbox/<checksum>.sock`,
named after the folder and the project, created 0600 in a folder created 0700. The prefix refuses
a folder that is a link or is not yours. A helper refuses a call from another configuration folder
or project. Every profile denies sandboxed commands writes to the helpers' folder, and the helper
refuses every call when an `allowUnixSockets` entry would let a command connect to its socket. A
command that could plant or reach the socket would decide what runs outside the sandbox. When no
helper can be reached, the prefix runs nothing and exits 126.

The helper refuses every call, with the reason, in five cases:

- a settings file cannot be read or is not valid JSON;
- a file's `sandbox.minimumVersion` asks for a newer copy, see [The keys](#the-keys);
- a file's `sandbox` block has a shape the helper cannot read, such as a list of something other
  than strings, or a key in `seatbelt` other than `profiles`;
- a Seatbelt profile is missing, is a link, is rejected by Seatbelt, or keeps the rules after it
  from applying, see [Seatbelt profiles](#seatbelt-profiles);
- the configuration folder lies where sandboxed commands may write, see
  [Several accounts](#several-accounts).

It never skips a file it cannot use: skipping a file with read denies in it would open what they
close.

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
- `/usr/bin/jq` and `/usr/bin/curl`, which macOS 15 and later ship, and `/usr/bin/git`, which
  needs the Xcode Command Line Tools (`xcode-select --install`). The sandbox runs these by path,
  never whichever ones a folder on `PATH` offers.

The installer brings its own Node, pinned and checked against a checksum, and the
sandbox-runtime version `package-lock.json` pins.

## Installing

```sh
curl -fsSL https://raw.githubusercontent.com/Baune8D/claude-code-sandbox/main/install.sh | sh
```

This installs the newest release into `~/.local/share/claude-code-sandbox` and links
`claude-sandbox` into `~/.local/bin`, or into the folder `CC_SANDBOX_BIN_DIR` names. Something else
by that name there is left as it is. `| sh -s <ref>` installs a branch, tag or commit instead.
`CC_SANDBOX_INSTALL_DIR` installs elsewhere, and `CC_SANDBOX_INSTALL_SOURCE=<checkout>` installs
from a local checkout:

```sh
CC_SANDBOX_INSTALL_SOURCE="$PWD" sh install.sh
```

### Updating

```sh
claude-sandbox update
```

It installs the newest release over the copy it belongs to, or the branch, tag or commit named after
it, and does nothing when the newest is installed. Run it in a terminal, or as
`! nosandbox claude-sandbox update` in Claude Code: no sandboxed command may write the sandbox.

When a newer release is out, a session starts with a line that says so. An installed copy asks
GitHub's API for the newest release at most once a day, in the background, sending nothing but the
request, and the next session tells you. `CC_SANDBOX_NO_UPDATE_CHECK=1` in your environment turns
it off.

An update builds the new copy beside the old one and swaps them with a rename. If anything fails,
or the update is stopped between the two renames, the old copy is put back. A helper still running
from the old copy notices that its files changed and gives way at the next call.

The installer writes `claude-settings.json` into the installed copy: the settings that switch the
sandbox on, with this copy's absolute paths filled in. Claude Code expands nothing in
`CLAUDE_CODE_SHELL_PREFIX`, `~` and `$HOME` included, so those paths cannot be written by hand
once for every machine.

## Switching it on

Switching it on and configuring it are separate steps. The settings that switch it on set:

- `env.CLAUDE_CODE_SHELL_PREFIX` to the prefix;
- `sandbox.enabled: false`, so that Claude Code's own sandbox does not try to start inside this
  one, which macOS refuses;
- the guard's and the file check's hooks, in exec form, so that they run without the prefix and
  can report one that is broken, and the session hook, as a shell command;
- `disableAllHooks: false`, so that a lower settings layer cannot switch the guard and the file
  check off;
- the ask rules `Bash(dangerouslyDisableSandbox:true)` and `Bash(nosandbox *)`, so that Claude
  Code asks you before either way out of the sandbox, in auto mode too;
- an `Edit` deny on the installed copy. The file check already closes it. The deny keeps it closed
  if the file check is missing, since Claude Code lets a call through when its hook cannot run.

They add no `allow` rule. In auto mode, Claude Code's classifier still decides every Bash call, as
it does without a sandbox. The sandbox only limits what an approved command can reach.

| Way | Who it reaches | What can undo it |
| --- | --- | --- |
| [`claude-sandbox enable`](#for-one-repository) | Sessions in one repository and its worktrees | Managed settings; a worktree's own `settings.local.json` (not measured) |
| [`--settings`](#with---settings) | The sessions started with it | Managed settings |
| [Managed settings](#as-managed-settings) | Every account on the Mac | Nothing |
| [User settings](#as-user-settings) | One account | A repository's settings |

### For one repository

```sh
claude-sandbox enable ~/Code/my-app
```

`enable` merges the settings above into the repository's `.claude/settings.local.json`, with
`env.CC_SANDBOX_PROJECT` set to the repository, so that every call of a session there is the
repository's. Your own entries in the file stay. Make sure git ignores the file, since it names
this copy's absolute paths.

Run it in the main checkout. A session in a worktree of the repository gets the main checkout's
`settings.local.json` from Claude Code, and with it the main checkout as its project, see
[Worktrees](#worktrees).

- `claude-sandbox status [folder]` shows where it is switched on, whether Claude Code trusts the
  project, which files the configuration comes from, what it opens and closes, why it refuses,
  when it does, and its warnings.
- `claude-sandbox disable [folder]` takes the settings out again and leaves the rest of the file.

Per Claude Code's documentation, `settings.local.json` ranks above the repository's
`.claude/settings.json`, so the repository's committed settings cannot undo it. A session in a
worktree also applies the worktree's own `settings.local.json`, and which of the two wins where
they differ is not measured.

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

It switches the sandbox on for every project of the sessions started with it, with your user and
managed settings and each project's own. It protects only those sessions. A session of the same
account started another way, such as with `CLAUDE_CONFIG_DIR` set by hand past a wrapper that would
add it, runs without the sandbox, and nothing says so.

Pass it from whatever starts `claude`: an alias, or a wrapper first on `PATH` for tools that start
`claude` without a shell, as [claude-code-accounts](https://github.com/Baune8D/claude-code-accounts)
does, see [Several accounts](#several-accounts). Subcommands take it too: `claude --settings <file>
--version` and `claude --settings <file> mcp list` ran as without it. A missing file stops
`claude`. The file is outside every settings layer, so nothing that writes settings files changes
it.

### As managed settings

```sh
sudo mkdir -p "/Library/Application Support/ClaudeCode/managed-settings.d"
sudo cp ~/.local/share/claude-code-sandbox/claude-settings.json \
  "/Library/Application Support/ClaudeCode/managed-settings.d/claude-code-sandbox.json"
```

Managed settings take precedence over every other settings file. Per Claude Code's documentation,
drop-in files in `managed-settings.d` merge with `managed-settings.json`: lists are joined, and
nested blocks such as `env` merge key by key. The drop-in route is taken from the documentation
and has not been measured yet. It reaches every account on the Mac, and every project of theirs.

If your organization delivers server-managed settings from claude.ai, Claude Code takes each key
from the first managed source that has it, the server's first. `env` is the exception: it is
merged variable by variable across all managed sources. The prefix then still arrives, but if the
server's settings carry `hooks`, the guard's hooks may not. Check with whoever administers them.
The sandbox reads its managed layer from the files on disk only, never from the server's settings.

To switch it off, delete the file.

### As user settings

Merge `claude-settings.json` into the configuration folder's `settings.json`. A plain
`jq '.[0] * .[1]'` would replace your own hook and permission lists rather than add to them. This
keeps them:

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
`.claude/settings.local.json`. Per Claude Code's documentation (not measured here), a repository's
settings can then override the prefix, which makes the guard refuse every Bash call, and set
`disableAllHooks` along with it, which turns the guard off as well, so that commands run without a
sandbox. Use `enable` or `--settings` where that matters.

A tool that rewrites the file can drop the merged entries. claude-code-accounts' `sync-settings`
is one: it replaces each list the base settings also have, hooks included.

### Several accounts

A session runs under the Claude Code configuration folder `CLAUDE_CONFIG_DIR` names, or
`~/.claude`. Tools such as claude-code-accounts set it, so that each folder is one account. The
sandbox follows the folder of each session:

- **Settings:** the folder's `settings.json` is the user layer, and a relative path in it starts
  from the folder. Its `.claude.json` is where the sandbox reads which projects Claude Code
  trusts.
- **The files that decide what the sandbox does** are closed to writes: the folder's
  `settings.json`; its `remote-settings.json`, the server's settings, which Claude Code ranks above
  the files that switch the sandbox on; and its `.claude.json`, and `~/.claude.json`, where Claude
  Code records which projects it trusts.
- **What Claude Code's own features need of it** is opened, its secrets apart, and so is what it
  links into `~/.claude`, see [Claude Code's configuration
  folder](#claude-codes-configuration-folder). The rest of `~/.claude` is as the configuration has
  it.
- **The helpers:** each folder has helpers of its own. Two accounts' sessions share neither
  settings nor a proxy.

The sandbox takes no settings from a configuration folder whose `settings.json` sandboxed commands
could write, judged both with and without that file's own entries, such as a folder inside a
checkout. A command could have written that `settings.json`, or the `.claude.json` that says which
projects are trusted. Such a session's Bash calls and file tools are refused, with the reason.

With claude-code-accounts, either run `claude-sandbox enable` in each repository that should run
sandboxed, or pass `--settings` from its wrapper for the accounts that should, in the branch that
picks their folder:

```sh
case "$CLAUDE_CONFIG_DIR" in
  "$HOME/.claude-personal" | "$HOME/.claude-client")
    exec "$HOME/.local/bin/claude" --settings "$HOME/.local/share/claude-code-sandbox/claude-settings.json" "$@" ;;
esac
exec "$HOME/.local/bin/claude" "$@"
```

Never switch it on for an account whose managed settings set a `CLAUDE_CODE_SHELL_PREFIX` of their
own. Managed settings rank above every other layer, so that prefix stays while this sandbox's hooks
merge in, and the guard refuses every Bash call, since the prefix is not the one next to it. The
same happens when two ways switch it on from two installed copies.

## Configuring it

### Where the configuration comes from

The sandbox reads the `sandbox` block of the settings files Claude Code reads, lowest first:

1. **User:** the configuration folder's `settings.json`.
2. **Project:** the project's `.claude/settings.json`.
3. **Local:** the project's `.claude/settings.local.json`.
4. **Managed:** `/Library/Application Support/ClaudeCode/managed-settings.json`, then the files
   in `managed-settings.d` in alphabetical order.

It merges them as Claude Code merges its settings: lists from every layer are joined, and for a
single value the highest layer that sets it wins. A path in a list is read as Claude Code reads
one: `/` or `//` from the root, `~/` from the home folder, and anything else from the project in
project, local and managed settings, or from the configuration folder in user settings. So `.` in
a repository's settings is the repository.

**The project is open without an entry.** Commands and Claude's file tools read and write the
project, the main checkout of its repository and the repository's worktrees, wherever they lie, once
Claude Code trusts the project. A `denyWrite`, a credential file, or a `denyRead` of something inside
them closes it again; a `denyRead` of the project itself or a folder above it does not. Three folders
are never opened this way: the home folder, one above it, and Claude Code's configuration folder.

The project's two files count only once Claude Code trusts the project, as its own record in the
configuration folder's `.claude.json` has it, for the repository's root. You trust a project by
accepting the trust dialog when you first start Claude Code there. `claude -p` shows no dialog and
records no trust. Measured on Claude Code 2.1.353, with no record: a `-p` session started at a
repository's root applied both of its files, and one started in a subfolder applied the root's
`settings.local.json` but not its `settings.json`. The sandbox counts neither without the record.
In a headless run in a repository you never opened in an interactive session, the session starts
with a warning that the project's settings do not count, and says to open it once.

When no layer has a `filesystem.denyRead` entry, the sandbox runs all the same, and the session
starts with a warning that commands can read every file your account can. A configuration that
only limits writes or the network is a configuration too. `claude-sandbox status` shows what the
sandbox reads, and the warnings.

### The keys

Claude Code's own `sandbox` keys mean what they mean there:

- `filesystem`: `allowRead`, `allowWrite`, `denyRead`, `denyWrite`;
- `network`: `allowedDomains`, `deniedDomains`, `allowUnixSockets`, `allowMachLookup`,
  `allowLocalBinding`;
- `credentials`: `files` and `envVars`, each entry with mode `deny` or `mask`;
- `excludedCommands`, `enableWeakerNetworkIsolation`, and `allowAppleEvents`, which counts from
  user and managed settings only, as in Claude Code.

Four are this sandbox's own. Claude Code ignores keys it does not know (measured on 2.1.353), so
the same file serves both:

- `minimumVersion`: the oldest version of this sandbox that reads the file right, such as `"0.2.0"`.
  An older copy refuses every command, and says to run `claude-sandbox update`. Set it in a
  repository's settings when they use something newer, so that a colleague's older copy does not
  misread them. Every layer's counts;
- `network.deniedLocalPorts`: ports on localhost that commands may not reach, see
  [Closed ports on localhost](#closed-ports-on-localhost);
- `seatbelt.profiles`: files of Seatbelt rules to append to the profile, see
  [Seatbelt profiles](#seatbelt-profiles).

Managed settings can limit what a repository opens, with Claude Code's own locks:

- `network.allowManagedDomainsOnly: true`: only managed settings' `allowedDomains` count;
- `filesystem.allowManagedReadPathsOnly: true`: only managed settings' `allowRead` counts;
- either the first lock, or `allowUnsandboxedCommands: false`: the project's two files cannot
  loosen the sandbox. Their `excludedCommands`, `allowedDomains`, `allowUnixSockets`,
  `allowMachLookup`, `allowRead`, `allowWrite` and Seatbelt profiles are left out, and so is a
  `true` for `allowLocalBinding` or `enableWeakerNetworkIsolation`. Their denies still count.

### A configuration for one repository

`examples/scoped-repository.json` is the smallest configuration that runs a Node project with
git. As the repository's `.claude/settings.json`, it lets commands read and write the repository
and nothing else of the home folder, and reach GitHub and npm and nothing else:

```json
{
  "sandbox": {
    "filesystem": {
      "denyRead": ["/Users", "/Volumes"],
      "allowRead": ["~/.gitconfig", "~/.config/git/config", "~/.config/git/ignore",
        "~/.npm", "~/.local/share/fnm", "~/.local/state/fnm_multishells"],
      "allowWrite": ["/private/tmp", "/tmp", "~/.npm"]
    },
    "network": {
      "allowedDomains": ["github.com", "*.github.com", "*.githubusercontent.com", "registry.npmjs.org"],
      "allowUnixSockets": ["/private/var/run/mDNSResponder"]
    },
    "credentials": {
      "envVars": [
        { "mode": "deny", "name": "GH_TOKEN" },
        { "mode": "deny", "name": "GITHUB_TOKEN" },
        { "mode": "deny", "name": "NPM_TOKEN" }
      ]
    },
    "seatbelt": { "profiles": [".claude/seatbelt/git.sb", ".claude/seatbelt/process-signals.sb"] }
  }
}
```

It names two of the example profiles, copied into the repository's `.claude/seatbelt`.

Add what your tools read and write as you meet it: a command that hits the sandbox fails with
`Operation not permitted`, or for the network with a refused connection or HTTP 403. Reading
outside `/Users` and `/Volumes`, such as the system's own folders and Homebrew's, stays open.

`examples/macos-developer.json` is the other end: a configuration for all of a developer's
repositories, as user settings, where its `./seatbelt` paths are in the configuration folder. It
opens the folders code lives in, the caches and toolchains of npm, Cargo, Gradle, Maven, Go, .NET,
Python, Composer, Ruby, Xcode, Playwright and Cypress, and their registries. It closes
`~/.claude.json`, the default account's login file, and the credential files of cloud CLIs, git and
publishing tools, and names every example profile, from the configuration folder's `seatbelt`
folder. Copy from it.

### Closed whatever the configuration opens

- **The project's settings.** The project's `.claude/settings.json` and
  `.claude/settings.local.json`, and those of the repository a call starts in, are closed to
  sandboxed commands and to Claude's file tools, whatever `allowWrite` says. That is what lets a
  repository configure everything, Seatbelt rules included: only you change it. They must be real
  files in a real `.claude` folder. The folders above them cannot be moved aside or replaced, and
  where the project or the repository a call starts in has no `.claude`, a call cannot make one at
  its root, as a folder moved into place there would bring settings with it. So a sandboxed `git
  worktree add .claude/worktrees/<name>` needs a `.claude` there already, as every project
  `claude-sandbox enable` switched on has. If the folder or either file is a link, made by hand,
  none of the project's settings count and the sandbox refuses: a link leads writes past the closed
  path. A `git checkout`, `pull` or `rebase` in the sandbox that would change one of them switches
  all the same, with exit 0, and leaves that file as it was, which git then reports as modified. A
  commit of everything would carry the old settings onto the branch. Run such a command outside the
  sandbox. The session hook tells the model so.
- **The Seatbelt profiles the configuration names**, closed the same way, see
  [Seatbelt profiles](#seatbelt-profiles).
- **The installed copy and the helpers' folder**, whose code and sockets decide what the sandbox
  allows, are closed to writes.
- **The files in the configuration folder that decide what the sandbox does**: its `settings.json`,
  `remote-settings.json` and `.claude.json`, see [Several accounts](#several-accounts).
- **What sandbox-runtime keeps closed of its own** below the folder a call starts in: the shell and
  ripgrep startup files, `.gitconfig`, and, unless a profile opens them, `.git/hooks`,
  `.git/config`, `.gitmodules`, `.claude/commands` and `agents`, `.mcp.json`, `.idea` and
  `.vscode`.

### Read denies and credential files

An `allowRead` entry at or inside a `denyRead` entry opens that path again: `~` in `allowRead`
under a `denyRead` of `/Users` opens the whole home folder. A file in `credentials.files` with mode
`deny` stays closed whatever `allowRead` says: sandbox-runtime states its deny again after every
`allowRead` entry. So put what must stay closed, such as `~/.aws`, in `credentials.files`, and keep
`denyRead` for the broad folders, such as `/Users`.

Write denies need no such care: `denyWrite` wins over `allowWrite` wherever they meet. The helper
states them again after sandbox-runtime's rules, which would let a file they name be created in an
`allowWrite` root. An entry means what it says: `*` in `allowedDomains` opens every domain.

### Seatbelt profiles

`seatbelt.profiles` names files of Seatbelt rules, which the helper appends to sandbox-runtime's
profile, in the order the layers name them:

```json
{ "sandbox": { "seatbelt": { "profiles": ["./seatbelt/git.sb", "~/dotfiles/sandbox/agent.sb"] } } }
```

A path reads as every path in its layer does, so `./seatbelt/git.sb` in user settings is in the
configuration folder, and `.claude/sandbox.sb` in a repository's settings is in the repository. The
sandbox applies none by itself: `examples/seatbelt` has one for each opening measured against a
tool that needed it, to copy and change.

| Example | Opens | For |
| --- | --- | --- |
| `git.sb` | `.git/hooks`, `.gitmodules` and `.git/config` below the folder a call starts in; creating `.git` | `git init` and `git clone`, which copy sample hooks; clones with submodules; `push -u` |
| `process-signals.sb` | Signals 0, HUP, INT, KILL and TERM to every process your account may signal | Stopping a dev server an earlier call started |
| `sysv-semaphores.sb` | System V semaphores | lmdb, and with it Angular's build cache |
| `sysctl-read.sb` | Every sysctl read | The `sysctl` command, and tools such as JetBrains' inspectcode |
| `ps.sb` | `/bin/ps`, started outside the sandbox | `ps`, which is setuid root, and macOS runs no setuid program inside a sandbox |
| `dotnet.sb` | The listings of the home folder and of `~/Library/Application Support`, not what is in them | .NET, which takes `UserProfile` and `LocalApplicationData` to be empty otherwise |
| `chromium.sb` | Mach service registration for Chromium, Electron, Chrome and Chrome for Testing, Chrome's `SingletonSocket`, and the Mach services they look up | Playwright and Cypress starting a browser |
| `ide-folders.sb` | `.idea` and `.vscode` below the folder a call starts in | IDE-generated and tracked project files |
| `claude-folders.sb` | `.claude/commands`, `.claude/agents` and `.mcp.json` below the folder a call starts in; creating `.claude` below the repository's root | A project's commands, agents and MCP servers, and packages that carry them |

Every other signal than those of `process-signals.sb` still reaches only the call's own processes:
SIGUSR1 opens a Node.js process's inspector, and SIGQUIT can make a JVM open an attach socket. A
browser started inside the sandbox needs `--no-sandbox`, which Playwright passes itself.

**Variables.** A profile can name these, defined before the first profile with their links
resolved, as Seatbelt matches paths:

| Variable | Is |
| --- | --- |
| `HOME` | The home folder |
| `PROJECT` | The project, see [The project](#the-project) |
| `CONFIG_DIR` | The session's Claude Code configuration folder |
| `CWD` | The folder the call starts in |
| `WRITABLE_CWD` | The folder the call starts in where commands may write it, as in the project, and a path that does not exist where they may not |

```scheme
; git init and git clone copy sample hooks, where commands may write the folder a call starts in.
(allow file-write* file-write-create file-write-unlink
  (require-all (subpath WRITABLE_CWD) (regex #"/\.git/hooks(/.*)?$")))
```

A rule on `CWD` applies wherever a call starts, a checkout the configuration keeps read-only
included, so the examples that open paths below it use `WRITABLE_CWD`.

**Order.** The helper appends, in this order:

1. the `deniedLocalPorts` rule, see [Closed ports on localhost](#closed-ports-on-localhost);
2. the configuration's write denies, stated again, see [Read denies and credential
   files](#read-denies-and-credential-files);
3. the profiles;
4. the sandbox's own protections: its own files closed to every write operation, by name, the
   folders above them to being moved aside or replaced, and the helpers' sockets to connections.

Seatbelt applies the last rule that matches, so a profile can open or close anything the settings
say, but not the sandbox itself. **One rule outranks the order:** a rule that names an operation
wins over one that names a wildcard of it, wherever each stands. sandbox-runtime allows creating
and removing files in every `allowWrite` root with rules that name `file-write-create` and
`file-write-unlink`, so a profile that closes or opens writes names all three:
`file-write* file-write-create file-write-unlink`. A rule that names only `file-write*` leaves
creating a file as sandbox-runtime has it.

**Checks.** A profile is refused, and with it every call, until it is fixed, when it:

- is missing, since its rules would be lost;
- is a link, since the sandbox closes it to writes by its path;
- is rejected by Seatbelt: when a profile changes, the helper runs a command under the new profile
  once, and refuses with Seatbelt's error;
- keeps the rules after it from applying, as one that redefines `deny` would: that command checks
  that a last rule, after the sandbox's own protections, still applies;
- lets a command write one of the sandbox's own files, which that command also tries.

The profiles the configuration names are closed to commands and to Claude's file tools, as the
project's settings are, and count from a project's settings only once Claude Code trusts it.

**The file check reads no profile.** What a profile opens stays closed to Claude's file tools, and
what a profile closes stays open to them. Close a path to both with the settings keys.

### Closed ports on localhost

`network.deniedLocalPorts` lists ports on localhost that commands may not reach. Use it for local
servers that take calls without a password, such as an IDE's MCP server, or a database proxy that
logs in with your identity. The helper closes each port twice:

- with a Seatbelt rule, for a command's own connections;
- with a `deniedDomains` entry for each spelling of loopback (`localhost`, `127.0.0.1`, `[::1]`,
  `0.0.0.0` and `[::]`), for the proxy. The proxy runs outside Seatbelt, and a command can send it
  a localhost address. The proxy checks `deniedDomains` first, so no `allowedDomains` entry,
  `localhost` or `*` included, opens them.

### Common additions

- **Git over SSH.** Add your agent's socket to `allowUnixSockets`: 1Password's is
  `~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock`, and `echo $SSH_AUTH_SOCK`
  shows another agent's. Add the public keys your `~/.ssh/config` names as `IdentityFile` to
  `allowRead`, since ssh reads them to pick the agent's key.
- **Commit signing with an SSH key file.** Git reads the file `user.signingkey` names, so add it,
  and its `.pub`, to `allowRead`. That gives sandboxed commands your signing key. Signing through
  an agent instead keeps the key out of their reach.
- **A private npm registry.** npm reads `~/.npmrc`, which often holds a publish token. Without it
  npm uses the public registry. Add it to `allowRead` only if yours points npm at a private
  registry.
- **Rubygems.** Bundler installs gems into the Ruby's own folder, such as `~/.rbenv/versions`. Add
  that folder to `allowWrite`, or run `bundle config set --local path vendor/bundle` to install
  them in the checkout.
- **.NET builds.** MSBuild's worker processes keep their sockets at `/tmp/MSBuild<pid>`, whatever
  `TMPDIR` says, and the compiler server in `TMPDIR`. With those closed, `dotnet build` waits minutes
  for workers it cannot reach. Open `/private/tmp` in `allowUnixSockets`, or only those names in a
  profile:

  ```scheme
  (allow network-bind
    (local unix-socket (regex #"^/private/tmp/(cc-sandbox-[0-9]+/|MSBuild[0-9]+$)")))
  (allow network-outbound
    (remote unix-socket (regex #"^/private/tmp/(cc-sandbox-[0-9]+/|MSBuild[0-9]+$)")))
  ```

  Set `MSBUILDDISABLENODEREUSE` to `1` and `UseSharedCompilation` to `false` in the settings' `env`
  as well: otherwise a build can hand its work to a worker an IDE started outside the sandbox.
- **Docker.** A command that can reach Docker's socket can start a container that mounts any
  folder of the host, so opening it gives the sandbox away. If you accept that, add your engine's
  socket to `allowUnixSockets`: `~/.orbstack/run/docker.sock` for OrbStack, or
  `~/.docker/run/docker.sock` for Docker Desktop.

### Claude Code's configuration folder

Claude Code's own features work whatever the configuration closes, the home folder included. The
sandbox opens what they need of their own, beside your configuration:

| For commands and Claude's file tools | Why |
| --- | --- |
| The configuration folder, read | Claude Code sources a shell snapshot from it before every Bash call, and skills, plugins and the tool output Claude is told to read lie in it |
| Its `.claude.json`, `backups` and `ide`, closed to reads | The account's login, its backups, and the IDE connection files, which hold the tokens of the IDEs' servers |
| Its `jobs`, written | Where Claude Code restarts a background session from |
| `/private/tmp/claude-<uid>/s`, written | Where Claude Code keeps the scratchpads it tells Claude to write temporary files to |
| The call's `/tmp/claude-<hex>-cwd`, written | The file each Bash call ends by writing its working directory to, which the helper reads from the command string |
| What the folder links into `~/.claude`, read | An account of claude-code-accounts shares `CLAUDE.md`, `agents` and skills with `~/.claude` by links, and Seatbelt matches the path a link leads to. Not its `ide` link |

| For Claude's file tools only | Why |
| --- | --- |
| `plans`, written | The plans Claude writes in plan mode |
| `projects/*/memory`, written | Auto memory, which a repository's worktrees share |
| `CLAUDE.md`, `skills`, `agents` and `commands`, written | Your own setup, which you edit with Claude |

Your configuration still decides over these: a `denyWrite` entry or a credential file closes any of
them, and an `allowRead` of one of the three secrets' very path opens it. A `denyRead` of the
folder does not close it, since the sandbox's opening lies inside it. Under another configuration
folder, the rest of `~/.claude` is as your configuration has it, closed where it closes `/Users`.

### Worktrees

Measured on Claude Code 2.1.353, with `claude-sandbox enable` run in the main checkout:

- A session started in a worktree of the repository gets the main checkout's
  `settings.local.json` from Claude Code, and with it the main checkout as its project. Claude Code
  also applies the worktree's own `.claude/settings.json` and `settings.local.json`, while the
  sandbox reads the main checkout's.
- So `.` in the configuration is the main checkout, and a relative path names a file there, not the
  worktree's own.
- The worktrees themselves are open wherever they lie, one a terminal keeps under
  `~/.warp/worktrees` included. A worktree counts when git's entry for it and the `.git` file in it
  name each other: a command can write the entry, but not the file in a folder that is closed to it.
- From a session in a worktree, the main checkout's settings files are closed too.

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
- **`excludedCommands`** from any layer run a matching simple command outside the sandbox. A
  command with a glob, a brace, a `~` or a `$` is not simple here, which is stricter than Claude
  Code.

Your own `!` commands run in the sandbox too, where Claude Code's sandbox lets them out. The prefix
cannot tell them apart from Claude's calls.

## The guard

`bin/claude-sandbox-guard` runs as four hooks and checks two things: that
`CLAUDE_CODE_SHELL_PREFIX` is the prefix next to it, and that the helper, started if none answers,
would wrap a call in the hook's working directory.

- **Before a Bash or Monitor call**, a failed check refuses the call with exit 2 and the reason.
- **Before a prompt**, a failed check lets the prompt through and tells both you and Claude why.
  Claude can go on with its other tools, unless the configuration cannot be used, in which case
  the file check refuses those too.

Claude Code blocks only on exit 2, so the guard turns any other exit, a crash included, into a
refusal.

After each call, the guard asks the helper whether a call from that session reached it. A call that
did not is let through, since that is more often a call Claude Code refused before it started a
shell. The third such call in a row stops the session's Bash and Monitor calls, since that is a
Claude Code that no longer runs calls through the prefix. The refusal names the command that lifts
the stop, which only you can run: `! nosandbox rm ~/.cache/claude-sandbox/tripped/<session>`.

The guard is a fault detector, not a defence. It does not have to hold against a command that
rewrites hooks or settings on purpose.

## The file check

`bin/claude-sandbox-file-check` is a PreToolUse hook on Read, Grep, Glob, Edit, MultiEdit, Write
and NotebookEdit. It reads the same settings layers as the helper, in a process of its own, so it
does not depend on a running helper. It allows:

- Read what a sandboxed command may read;
- Grep and Glob, a search of a folder that is readable and has nothing closed below it;
- Edit, Write and NotebookEdit what a sandboxed command may write, plus Claude Code's own folders,
  which commands only read: in the session's configuration folder, the plans, every project's auto
  memory, `CLAUDE.md`, and `skills`, `agents` and `commands`, see [Claude Code's configuration
  folder](#claude-codes-configuration-folder).

It checks the one absolute path a tool names, as given, and follows the links in it as the kernel
would. A path that is not absolute, or not in normal form (with `.` or `..` parts), is refused,
since a `..` after a link lands somewhere other than the same path with the `..` dropped. A call
it cannot check is refused, and so is every call while the configuration cannot be used.

It may refuse more than the sandbox, never less, by the settings keys. Two exceptions: what a
Seatbelt profile closes, since the check reads no profile, and sandbox-runtime's own protections
below the folder a call starts in, such as `.zshrc`, which it does not repeat because the package
does not export them.

Claude Code's own `permissions.blockWritesOutsideWorkingDirectories` would bind the writing tools
to the working directories instead, but it also removes `EnterWorktree` and `ExitWorktree` from
the session.

## Compared with Claude Code's sandbox

Opened, where Claude Code's sandbox has no key for it:

- **Whatever your Seatbelt profiles open**, see [Seatbelt profiles](#seatbelt-profiles).
- **What Claude Code's own features need**, its configuration folder among it, whatever the
  configuration closes, see [Claude Code's configuration folder](#claude-codes-configuration-folder).

Closed, where Claude Code's sandbox leaves it open:

- **The folder a session starts in.** Claude Code's sandbox writes wherever the session starts.
  This one writes the project and its worktrees, once Claude Code trusts it, where `allowWrite`
  opens, and in what Claude Code's own features need, wherever a call starts.
- **The project's settings files**, to commands and to Claude's file tools.
- **An untrusted project's settings.** Claude Code applied them in a `claude -p` session started
  at the repository's root.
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
- **Claude Code's internals outside its configuration folder are not closed**, such as its daemon
  folders under `/private/tmp`, which its sandbox closes. Add them to `denyRead` and `denyWrite` if
  you want them closed.

## What it protects, and what it does not

The sandbox is a guard rail, not containment. It keeps Claude away from your credentials, your
identities and what they reach, so that Claude does not query something sensitive just because
the access is there. It is not built against prompt injection or an agent that wants out, and it
has known ways out:

- **Files that later run outside the sandbox.** A sandboxed command can write git hooks and
  `.git/config` with a profile such as `git.sb`, npm scripts, the scripts a repository's `.claude`
  settings name as hooks, and `.mcp.json` with one such as `claude-folders.sb`. All of these run
  outside the sandbox later. Only the project's two settings files are closed.
- **Another checkout's settings.** The settings files closed are the project's and those of the
  repository a call starts in. Another worktree of the project, or a repository elsewhere that
  `allowWrite` opens, keeps its `.claude/settings.local.json` writable, and with `enable`, Claude
  Code applies a worktree's own one next to the activation in a session there.
- **With user settings, the next session.** A repository's settings rank above user settings and
  can switch the sandbox off, see [As user settings](#as-user-settings).
- **The environment of your other processes.** sandbox-runtime's profile lets a command read the
  arguments and environment of every process you run, Claude Code's included, through the
  `kern.procargs2` sysctl. A credential variable stripped from commands can still be read there.
- **Apple Events and Launch Services**, which `allowAppleEvents` opens so that `open` works. A
  command can drive other apps through them.
- **Secrets in files tools read on every run.** `examples/macos-developer.json` leaves these
  readable, since their tools fail or misbehave without them:
  - Gradle's `~/.gradle/gradle.properties`;
  - NuGet's `~/.nuget/NuGet/NuGet.Config`;
  - Maven's `~/.m2/settings.xml`;
  - Docker's `~/.docker/config.json`, which holds registry logins unless a `credsStore` is set;
  - gh's token, which gh keeps in the keychain or in `~/.config/gh/hosts.yml`. gh is meant to work
    in the sandbox, so its token is reachable there.

  If you keep secrets in any of these, close them in `credentials.files`.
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
- The trust record, `projects[<repository root>].hasTrustDialogAccepted` in the configuration
  folder's `.claude.json`. If it moves, a project's settings stop counting, and every session
  there starts with a warning that they do not.
- Where Claude Code keeps what its features need: the shell snapshots in the configuration
  folder, the scratchpads in `/private/tmp/claude-<uid>/s`, and the file a Bash call ends by
  writing its working directory to, `/tmp/claude-<hex>-cwd`, named in the command string (measured
  on Claude Code 2.1.353). If they move, those features stop working in the sandbox.
- A SessionStart hook's `systemMessage` being shown to you, as Claude Code's documentation says.
  Not measured: if it is not shown, the model still has the warnings.
- Which settings files a session applies: a worktree session gets the main checkout's
  `settings.local.json`, and unknown keys are ignored.

Seatbelt's profile language, which your profiles are written in: its operation names, and that
one naming an operation outranks one naming a wildcard of it, as measured on macOS 27.3.

Internals of sandbox-runtime:

- The profile text that `injectRules` appends to.
- The read order the file check repeats.
- `updateConfig`, and its proxy reading the configuration at each connection.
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
| `bin/claude-sandbox` | `enable`, `disable`, `status` and `update` |
| `bin/claude-sandbox-prefix` | `CLAUDE_CODE_SHELL_PREFIX`: asks the helper how to run each Bash-tool call |
| `bin/claude-sandbox-guard` | The guard's hooks |
| `bin/claude-sandbox-file-check` | The file check's hook |
| `bin/nosandbox` | Runs your own `!` command outside the sandbox |
| `hooks/session-context.sh` | The SessionStart hook |
| `lib/daemon.ts` | The helper |
| `lib/settings.ts` | Validates and merges the settings layers, and reads trust |
| `lib/policy.ts` | Turns the configuration into sandbox-runtime's configuration and Seatbelt rules, and decides the file check |
| `lib/host.ts` | Finds and reads the settings files, git and resolved paths |
| `lib/cli.ts` | `claude-sandbox`, and the settings that switch the sandbox on |
| `lib/install.ts` | Where this copy lies, and whether it is an installed one |
| `lib/version.ts` | This copy's version, and the check for a newer release |
| `lib/command-text.ts` | Reads the model's command out of Claude Code's string |
| `lib/decide.ts` | Decides whether a call runs in the sandbox |
| `lib/file-check.ts` | The file check |
| `lib/describe.ts` | What the session hook says about the configuration |
| `lib/daemon-process.ts` | Starts one helper between callers that start at once |
| `lib/helper-client.sh` | How the prefix and the guard reach the helper |
| `lib/patch-sandbox-runtime.ts` | Patches sandbox-runtime's HTTPS tunnel |
| `examples/` | Configurations and Seatbelt profiles to start from |

The prefix, the guard and the helper honour a few variables for the test suites, which an
installed copy ignores:

- `CC_SANDBOX_SOCKET` moves the socket.
- `CC_SANDBOX_DAEMON` names another helper.
- `CC_SANDBOX_USER_SETTINGS` names another file in place of the configuration folder's
  `settings.json`.
- `CC_SANDBOX_MANAGED_DIR` names another folder in place of the managed settings folder.
- `CC_SANDBOX_CLAUDE_JSON` names another file in place of the configuration folder's
  `.claude.json`.
- `CC_SANDBOX_UPDATE_FILE` names another file for the newest release seen.

Four more work everywhere:

- `CC_SANDBOX_NO_UPDATE_CHECK=1` turns the check for a newer release off.
- `CC_SANDBOX_PROJECT` names the project, as `enable` sets it.
- `CC_SANDBOX_LOG` names a file the helper logs each decision to.
- `CC_SANDBOX_IDLE_SECONDS` stops a helper that no call has reached for that long.

## License

[MIT](LICENSE). sandbox-runtime, which the installer downloads, is Anthropic's, under the Apache
License 2.0.

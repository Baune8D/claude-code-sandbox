#!/usr/bin/env bash

# Suite for claude-sandbox-prefix and the helper behind it. It must run outside any sandbox,
# Claude Code's included, because Seatbelt cannot be applied from inside another one:
#
#     bash test/sandbox.test.sh
#
# Each case hands the prefix a string shaped like the ones Claude Code builds: a Bash-tool
# call ends in `&& pwd -P >| <file>` or carries its text in __CLAUDE_CC_COMMAND_TEXT, and a
# hook carries CLAUDE_PROJECT_DIR. The managed settings are the example configuration with
# excludedCommands replaced and fixtures added, so the excluded cases do not depend on the live list. The developer's
# own settings are a file of the suite's own, which nothing writes until the cases for it, so the
# developer's real ~/.claude/settings.json adds nothing. The helper listens on a socket of the
# suite's own and is stopped when the suite ends.

set -u
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CLAUDE_CONFIG_DIR CC_SANDBOX_PROJECT CC_SANDBOX_CLAUDE_JSON

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PREFIX="$ROOT/bin/claude-sandbox-prefix"
PASS=0
FAIL=0
WORK="$(mktemp -d)"
JOB_DIR="$HOME/.claude/jobs/zz-cc-sandbox-test-$$"
CLAUDE_TMP="/private/tmp/claude-$(id -u)"
PROBE="zz-cc-sandbox-test-$$"
PROBE_SESSION="$PROBE/session"
CLOSED_SOCKETS="$HOME/$PROBE-sockets"
OPEN_SOCKET="/private/tmp/$PROBE.sock"
JETBRAINS_PROBE="$HOME/Library/Application Support/JetBrains/$PROBE"
APP_SUPPORT_PROBE="$HOME/Library/Application Support/$PROBE"
HOME_PROBE="$HOME/$PROBE"
# A repository in the home folder that the suite's policy opens for reading and not for writing.
READONLY_PROBE="$HOME/$PROBE-readonly"
cleanup() {
    for pid in "$WORK"/*/daemon.sock.pid "$CLAUDE_TMP/${PROBE:?}"/h/daemon.sock.pid; do [[ -f $pid ]] && kill "$(cat "$pid")" 2>/dev/null; done
    rm -rf "$WORK" "$JOB_DIR" "$CLAUDE_TMP/${PROBE:?}" "$HOME/.claude/ide/$PROBE" "$HOME/.cache/claude-sandbox/zz-probe-$$" "$READONLY_PROBE" \
        "$CLOSED_SOCKETS" "$OPEN_SOCKET" "$JETBRAINS_PROBE" "$APP_SUPPORT_PROBE" "$HOME_PROBE" "$HOME_PROBE.txt" "$HOME/.claude/backups/$PROBE" "$HOME/$PROBE-equal" "$HOME/$PROBE-linked" "$HOME/$PROBE-glob" \
        "$HOME/$PROBE-credequal" "$HOME/$PROBE-creddir" "$HOME/$PROBE-config" "$HOME/$PROBE-cfgopened" "$HOME/.claude/$PROBE-shared" "$HOME/.claude/$PROBE-private"
}
trap cleanup EXIT

mkdir -p "$WORK/managed"
POLICY="$WORK/managed/managed-settings.json"
jq '.sandbox.excludedCommands = ["ls *"]
    | .sandbox.network.deniedLocalPorts = [15001, 15002, 15003]
    | .sandbox.allowAppleEvents = true
    | .permissions.deny += ["Read(~/.claude/backups/**)"]
    | .sandbox.seatbelt.profiles |= map(sub("^\\./seatbelt"; $seatbelt))
    | .sandbox.filesystem.denyRead += ["~/.claude/seed-admin", "~/.claude/daemon", "~/.claude/file-history", "~/.claude/bridge-spawn",
        "~/.claude/ide", "/private/tmp/cc-daemon-*", "/private/tmp/claude-*/bash-edit-diff"]
    | .sandbox.filesystem.denyWrite += ["/private/tmp/cc-daemon-*", "/private/tmp/claude-*/bash-edit-diff",
        "/private/tmp/claude-*/plugin-tool-staging", "/private/tmp/claude-*/*/*/tasks"]
    | .sandbox.filesystem.denyWrite += [$closed, $rootclosed]
    | .sandbox.credentials.envVars += [{name: "CC_SANDBOX_TEST_MASKED", mode: "mask"}]
    | .sandbox.filesystem.allowRead += [$readonly, $public, $equal, $linked, $globbed]
    | .sandbox.filesystem.denyRead += [$private, $equal, ($linked + "/repo/private"), ($globbed + "/secret/**")]
    | .sandbox.credentials.files += [{mode: "deny", path: $credential}, {mode: "deny", path: $credequal}, {mode: "deny", path: $creddir}]
    | .sandbox.filesystem.allowRead += [$credequal, ($creddir + "/inner")]' --arg closed "$WORK/repo/.vscode/closed.json" --arg rootclosed "$WORK/repo/closed.json" --arg readonly "$READONLY_PROBE" --arg seatbelt "$ROOT/examples/seatbelt" \
    --arg private "$READONLY_PROBE/private" --arg public "$READONLY_PROBE/private/public" --arg credential "$READONLY_PROBE/credential" \
    --arg equal "$HOME/$PROBE-equal" --arg linked "$HOME/$PROBE-linked" --arg globbed "$HOME/$PROBE-glob" \
    --arg credequal "$HOME/$PROBE-credequal" --arg creddir "$HOME/$PROBE-creddir" \
    "$ROOT/examples/macos-developer.json" > "$POLICY"
export CC_SANDBOX_MANAGED_DIR="$WORK/managed"
export CC_SANDBOX_USER_SETTINGS="$WORK/user-settings.json"
export CC_SANDBOX_SOCKET="$WORK/helper/daemon.sock"
export CC_SANDBOX_LOG="$WORK/helper.log"
export PATH="$ROOT/bin:$PATH"

APP_SUPPORT="$HOME/Library/Application Support"
# A folder under it that the policy does not open, made here, outside the sandbox, so that the
# case does not depend on which folders the machine has.
mkdir -p "$APP_SUPPORT_PROBE" || exit 1

# A folder and a file in the home folder, made the same way. The home folder's own listing is open
# in the sandbox, so what tells a call in the sandbox from one outside it is whether it can read
# what lies in the home folder: the policy opens neither of these.
mkdir -p "$HOME_PROBE" && : >"$HOME_PROBE/marker" && printf 'probe\n' >"$HOME_PROBE.txt" || exit 1
HOME_SENTINEL="ls '$HOME_PROBE' >/dev/null 2>&1 && echo home readable || echo home blocked"

REPO="$WORK/repo"
git init -q "$REPO"
mkdir -p "$REPO/.claude" "$REPO/node_modules/pkg"
# The suite's project, as an activation in the repository's own settings names it, so that every
# call is the repository's wherever it runs, and Claude Code's record trusts it, so that its settings
# count.
export CC_SANDBOX_PROJECT="$REPO"
jq -n --arg repo "$(cd "$REPO" && pwd -P)" '{projects: {($repo): {hasTrustDialogAccepted: true}}}' > "$WORK/claude.json"
export CC_SANDBOX_CLAUDE_JSON="$WORK/claude.json"
# The repository's own exclusions, one in each project settings file Claude Code reads. Neither file
# can be written by a sandboxed command, so the helper reads both.
printf '{"sandbox":{"excludedCommands":["wc *"]}}\n' > "$REPO/.claude/settings.json"
printf '{"sandbox":{"excludedCommands":["head *"]}}\n' > "$REPO/.claude/settings.local.json"

cat > "$WORK/sysv.c" <<'EOF'
#include <stdio.h>
#include <sys/ipc.h>
#include <sys/sem.h>
int main(void) {
  int id = semget(IPC_PRIVATE, 1, IPC_CREAT | 0600);
  struct sembuf op = {0, 1, 0};
  if (id < 0 || semop(id, &op, 1) < 0) { puts("sysv blocked"); return 0; }
  semctl(id, 0, IPC_RMID);
  puts("sysv ok");
  return 0;
}
EOF
cc -o "$WORK/sysv" "$WORK/sysv.c"

# bash_call <command text> — runs it as an inline Bash-tool call from the repo.
bash_call() { bash_call_in "$REPO" "$1"; }

# bash_call_in <dir> <command text> — the same, from another folder.
bash_call_in() {
    local quoted
    printf -v quoted '%q' "$2"
    (cd "$1" && env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval $quoted < /dev/null && pwd -P >| $WORK/cwd" 2>&1)
}

# guard <mode> [session tool_use_id command event flagged] — runs claude-sandbox-guard as Claude
# Code runs the hook for a call in the repo; flagged `true` is a call the model sent with
# dangerouslyDisableSandbox.
guard() {
    jq -cn --arg cwd "$REPO" --arg s "${2-s-1}" --arg id "${3-}" --arg c "${4-true}" --arg ev "${5-PreToolUse}" --argjson f "${6-false}" \
        '{session_id: $s, cwd: $cwd, hook_event_name: $ev, tool_name: "Bash",
          tool_input: ({command: $c} + if $f then {dangerouslyDisableSandbox: true} else {} end)} + if $id != "" then {tool_use_id: $id} else {} end' |
        CLAUDE_CODE_SHELL_PREFIX="$PREFIX" "$ROOT/bin/claude-sandbox-guard" "$1" 2>&1
    echo "exit $?"
}

# check <name> <expected substring> <actual output>
check() {
    if [[ $3 == *"$2"* ]]; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3"
    fi
}

check "the guard lets a call through when the helper is healthy" "exit 0" "$(guard pre-tool)"
check "and a prompt" "exit 0" "$(guard prompt)"

check "a hook runs outside the sandbox" "home readable" \
    "$(CLAUDE_PROJECT_DIR="$REPO" "$PREFIX" "$HOME_SENTINEL")"

check "a Bash-tool call runs in the sandbox" "home blocked" \
    "$(bash_call "$HOME_SENTINEL")"

rm -f "$WORK/cwd"
bash_call 'true' > /dev/null
check "the call writes Claude Code's cwd file" "$REPO" "$(cat "$WORK/cwd" 2>/dev/null)"

# shellcheck disable=SC2016  # the string is Claude Code's; the shell behind the prefix expands it
check "a call whose text is carried in the environment runs in the sandbox" "home blocked" \
    "$(cd "$REPO" && env -u CLAUDE_PROJECT_DIR __CLAUDE_CC_COMMAND_TEXT="$HOME_SENTINEL" \
        "$PREFIX" 'eval "$__CLAUDE_CC_COMMAND_TEXT" && pwd -P >| /dev/null' 2>&1)"

check "a string of unknown shape without CLAUDE_PROJECT_DIR runs in the sandbox" "home blocked" \
    "$(env -u CLAUDE_PROJECT_DIR "$PREFIX" "$HOME_SENTINEL" 2>&1)"

check "a simple excluded command runs outside the sandbox" "marker" "$(bash_call "ls $HOME_PROBE")"
check "an excluded command in a chain stays in the sandbox" "Operation not permitted" "$(bash_call "ls $HOME_PROBE && true")"
check "a command the repository's settings.json excludes runs outside the sandbox" "GlobalPreferences" "$(bash_call "wc -c $HOME/Library/Preferences/.GlobalPreferences.plist")"
check "and so does one its settings.local.json excludes, which commands cannot write either" "bplist" \
    "$(bash_call "head -c 6 $HOME/Library/Preferences/.GlobalPreferences.plist")"
check "the repository's exclusion in a chain stays in the sandbox" "Operation not permitted" "$(bash_call "wc -c $HOME/Library/Preferences/.GlobalPreferences.plist && true")"
check "nosandbox runs outside the sandbox" "marker" "$(bash_call "nosandbox ls $HOME_PROBE")"
check "nosandbox after another command stays in the sandbox and refuses" "126" "$(bash_call "true; nosandbox ls $HOME_PROBE" >/dev/null 2>&1; echo $?)"

# A pass: the guard's pre-call hook names a call the model sent with dangerouslyDisableSandbox, and
# the session's call with that text then runs outside the sandbox, once.
guard pre-tool s-flag toolu_flag1 "$HOME_SENTINEL" PreToolUse true > /dev/null
check "a call the model sent with dangerouslyDisableSandbox runs outside the sandbox" "home readable" \
    "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "$HOME_SENTINEL")"
check "the pass is used up, so the same text again stays in the sandbox" "home blocked" \
    "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "$HOME_SENTINEL")"
guard pre-tool s-flag toolu_flag2 "cd / && FOO=1 $HOME_SENTINEL | cat" PreToolUse true > /dev/null
check "the flag takes a whole chain out, whatever comes first" "home readable" \
    "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "cd / && FOO=1 $HOME_SENTINEL | cat")"
guard pre-tool s-flag toolu_flag3 "$HOME_SENTINEL" PreToolUse true > /dev/null
guard pre-tool s-flag toolu_flag4 "$HOME_SENTINEL" > /dev/null
check "a flagged call the developer refused gives a later unflagged one with its text no pass" "home blocked" \
    "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "$HOME_SENTINEL")"
guard pre-tool s-flag toolu_flag5 "$HOME_SENTINEL" PreToolUse true > /dev/null
check "another session's pass does not let a call out" "home blocked" "$(CLAUDE_CODE_SESSION_ID=s-elsewhere bash_call "$HOME_SENTINEL")"
check "nor one that names no session" "home blocked" "$(unset CLAUDE_CODE_SESSION_ID; bash_call "$HOME_SENTINEL")"
check "while the session's own call still uses it" "home readable" "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "$HOME_SENTINEL")"
guard pre-tool s-flag toolu_flag6 "$HOME_SENTINEL"$'\n' PreToolUse true > /dev/null
check "a flagged command that ends in a newline, as a heredoc's often does, runs outside the sandbox" "home readable" \
    "$(CLAUDE_CODE_SESSION_ID=s-flag bash_call "$HOME_SENTINEL"$'\n')"
check "the helper logs the pass and the call it let out" '["pass",null]["unsandboxed","dangerouslyDisableSandbox"]' \
    "$(jq -c 'select(.mode == "pass" or .mode == "unsandboxed") | [.mode, .reason]' "$CC_SANDBOX_LOG" | tr -d '\n')"

check "the exit code comes back" "exit 7" "$(bash_call 'exit 7'; echo "exit $?")"
# shellcheck disable=SC2016  # expanded by the sandboxed shell
check "TMPDIR exists and can be written, as mktemp and git's commit signing need" "tmp ok" \
    "$(bash_call 'f=$(mktemp) && echo x > "$f" && rm "$f" && d=$(mktemp -d) && mkdir "$d/tasks" && rmdir "$d/tasks" "$d" && echo tmp ok')"

check "SysV semaphores work" "sysv ok" "$(bash_call "$WORK/sysv")"
check "sysctl vm.swapusage can be read" "total =" "$(bash_call '/usr/sbin/sysctl -n vm.swapusage')"

# Processes: one this suite starts outside any sandbox, and one an earlier call starts in its own.
OUTSIDE_PID=$(sleep 300 > /dev/null 2>&1 & echo $!)
EARLIER_PID=$(bash_call 'sleep 300 > /dev/null 2>&1 & echo $!' | tail -n 1)
check "a command can stop a process an earlier call started" "stopped" \
    "$(bash_call "kill $EARLIER_PID && echo stopped")"
check "and signal one outside the sandbox with the signals that stop it" "signalled" \
    "$(bash_call "kill -0 $OUTSIDE_PID && kill -HUP $OUTSIDE_PID && echo signalled")"
OUTSIDE_PID=$(sleep 300 > /dev/null 2>&1 & echo $!)
# A refusal is the sandbox's, not a process that was gone: the error says so, and the process
# outlives all three, as it would not a signal it got.
check "but not with SIGUSR1, which opens a Node.js process's inspector" "Operation not permitted" \
    "$(bash_call "kill -USR1 $OUTSIDE_PID")"
check "nor with SIGQUIT, which starts a JVM's attach listener" "Operation not permitted" \
    "$(bash_call "kill -QUIT $OUTSIDE_PID")"
check "nor any other signal the rule does not list" "Operation not permitted" \
    "$(bash_call "kill -USR2 $OUTSIDE_PID")"
check "and the process those were sent to is still there" "alive" "$(kill -0 "$OUTSIDE_PID" 2>/dev/null && echo alive)"
# shellcheck disable=SC2016  # expanded by the sandboxed shell
check "while the call's own processes take every signal, as before" "own ok" \
    "$(bash_call 'sleep 300 & p=$!; kill -USR1 $p && echo own ok')"
kill "$OUTSIDE_PID" "$EARLIER_PID" 2>/dev/null
check "ps runs, also in a pipe" "ps ok" "$(bash_call "/bin/ps -ax -o pid= | grep -qx ' *$$' && echo ps ok")"
check "pgrep reads the process list through sysmond" "pgrep ok" "$(bash_call '/usr/bin/pgrep -x bash >/dev/null && echo pgrep ok || echo "pgrep failed, exit $?"')"
check "the Application Support folder passes access(), which .NET's LocalApplicationData needs" "readable" \
    "$(bash_call 'python3 -I -c "import os; print(\"readable\" if os.access(os.path.expanduser(\"~/Library/Application Support\"), os.R_OK) else \"closed\")"')"
check "and .NET's folder under it, where dotnet run builds a single .cs file, can be written" "wrote" \
    "$(bash_call "mkdir -p '$APP_SUPPORT/dotnet' && echo x > '$APP_SUPPORT/dotnet/$PROBE' && rm '$APP_SUPPORT/dotnet/$PROBE' && echo wrote")"
check "but a folder under it that the policy does not open stays closed" "blocked" \
    "$(bash_call "ls '$APP_SUPPORT_PROBE' >/dev/null 2>&1 && echo readable || echo blocked")"
check "the home folder passes access(), which .NET's UserProfile needs" "readable" \
    "$(bash_call 'python3 -I -c "import os; print(\"readable\" if os.access(os.path.expanduser(\"~\"), os.R_OK) else \"closed\")"')"
check "and its listing names what lies in it" "$PROBE" "$(bash_call "ls -a ~ | grep -Fx '$PROBE'")"
check "but a file in it that the policy does not open stays closed" "blocked" \
    "$(bash_call "cat '$HOME_PROBE.txt' >/dev/null 2>&1 && echo readable || echo blocked")"
# The rule's regex also matches a file directly under /Users; its vnode-type is what keeps one
# closed. macOS puts .localized there, and the suite cannot write there, so it uses that one.
if [[ -f /Users/.localized && -r /Users/.localized ]]; then
    check "and so does a file directly under /Users" "blocked" \
        "$(bash_call "cat /Users/.localized >/dev/null 2>&1 && echo readable || echo blocked")"
fi

check "an allowed domain is reachable" "200" "$(bash_call "curl -s --max-time 10 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/")"
# Playwright's browser downloads start there, and redirect to storage.googleapis.com, which is allowed.
check "Playwright's download host is reachable" "reached" \
    "$(bash_call "curl -s --max-time 10 -o /dev/null https://cdn.playwright.dev/ && echo reached || echo refused")"
# Over http, as after the policy adds the domain below: example.com's certificate fails
# verification in the sandbox, not yet explained, so https would fail either way.
check "a domain not on the list is refused by the sandbox's proxy" "X-Proxy-Error: blocked-by-allowlist" \
    "$(bash_call "curl -s --max-time 10 -D - -o /dev/null http://example.com/")"
# Through mDNSResponder's socket, which the policy opens: getaddrinfo failed for every name without it.
check "the system resolver answers in the sandbox, also for a domain not on the list" "resolved" \
    "$(bash_call "node -e \"require('node:dns').lookup('example.com', e => console.log(e ? e.code : 'resolved'))\"")"

# A socket in a folder no allowUnixSockets entry opens cannot be reached, as a database proxy's
# sockets that need no password must not be. Sockets of the suite's own stand in: a socket file no
# process listens on refuses a connect that the sandbox lets through.
mkdir -p "$CLOSED_SOCKETS"
for socket in "$CLOSED_SOCKETS/.s.PGSQL.5432" "$OPEN_SOCKET"; do
    python3 -I -c 'import socket, sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' "$socket"
done
connect_unix='python3 -I -c "import socket, sys; socket.socket(socket.AF_UNIX).connect(sys.argv[1])"'
check "a socket in a folder the policy does not open cannot be reached" "Operation not permitted" \
    "$(bash_call "$connect_unix $CLOSED_SOCKETS/.s.PGSQL.5432")"
check "while one in /private/tmp, which the policy opens, can" "Connection refused" \
    "$(bash_call "$connect_unix $OPEN_SOCKET")"
# A JetBrains IDE's global data sources can hold database logins, passwords included. An IDE
# folder of the suite's own stands in for a real one.
mkdir -p "$JETBRAINS_PROBE/options"
for file in dataSources.xml dataSources.local.xml other.xml; do echo x > "$JETBRAINS_PROBE/options/$file"; done
printf -v probe_options '%q' "$JETBRAINS_PROBE/options"
check "a JetBrains IDE's data sources cannot be read, while its other settings can" "blocked blocked readable" \
    "$(bash_call "for f in dataSources.xml dataSources.local.xml other.xml; do cat $probe_options/\$f >/dev/null 2>&1 && echo readable || echo blocked; done" | tr '\n' ' ')"
check "nor written" "Operation not permitted" "$(bash_call "echo y > $probe_options/dataSources.xml")"
# The suite's policy names three ports in deniedLocalPorts. Each is refused to a command's own
# connections, whether anything listens on it or not, read from the policy, so a port added there is
# checked too.
rule_ports=$(jq -r '.sandbox.network.deniedLocalPorts[]' "$POLICY" | tr '\n' ' ')
probe_ports() { bash_call "for p in $1; do (: </dev/tcp/127.0.0.1/\$p) 2>&1 | grep -q 'Operation not permitted' && echo denied || echo open; done" | tr '\n' ' '; }
check "the policy names the closed ports" "15001" "$rule_ports"
check "every port deniedLocalPorts names is refused" \
    "$(for _ in $rule_ports; do printf 'denied '; done)" "$(probe_ports "$rule_ports")"
check "while other ports are not" "open open " "$(probe_ports '1433 5432')"
check "nor another port on localhost" "Connection refused" "$(bash_call ': </dev/tcp/127.0.0.1/1')"

check "a file in the checkout can be written" "wrote" "$(bash_call 'echo x > notes.txt && echo wrote')"
check "and all of its .claude but the settings files, the folders sandbox-runtime closes included" "wrote" \
    "$(bash_call 'mkdir -p .claude/skills/x .claude/hooks .claude/commands .claude/agents && echo x > .claude/skills/x/SKILL.md && echo x > .claude/hooks/h.sh && echo x > .claude/commands/c.md && echo x > .claude/agents/a.md && echo wrote')"
BARE="$WORK/bare"
git init -q "$BARE" && mkdir -p "$BARE/pkg" || exit 1
# The root of the repository a call starts in keeps its .claude from being made, as the folder above
# the settings files the sandbox closes there: a folder moved into place there would bring settings.
check "a checkout without .claude cannot create one at its root, above the settings files the sandbox closes" "refused" \
    "$(bash_call_in "$BARE" 'mkdir .claude 2>/dev/null && echo made || echo refused')"
check "while a folder in it can, with its commands, as claude-folders.sb lets it" "wrote" \
    "$(bash_call_in "$BARE" 'mkdir -p pkg/.claude/commands && echo x > pkg/.claude/commands/c.md && echo wrote')"
check "and .mcp.json" "wrote" "$(bash_call 'echo {} > .mcp.json && echo wrote')"
check "a profile's opening comes after the configuration's denyWrite, so ide-folders.sb opens a file there it closes" "wrote" \
    "$(bash_call 'mkdir -p .vscode && echo x > .vscode/closed.json && echo wrote')"
check "the shell startup files stay closed, as in Claude Code's sandbox" "Operation not permitted" "$(bash_call 'echo x > .bashrc')"
check "and so does .ripgreprc" "Operation not permitted" "$(bash_call 'mkdir -p sub && echo x > sub/.ripgreprc')"
check "the .git of the folder a call starts in cannot be moved out of the way, which sandbox-runtime forbids of its own" "Operation not permitted" "$(bash_call 'mv .git .git-x && mv .git-x .git && echo moved')"
check "nor its .claude" "Operation not permitted" "$(bash_call 'mv .claude .claude-x && mv .claude-x .claude && echo moved')"
mkdir -p "$REPO/kept/in/place"
check "nor a folder above the one a call starts in" "Operation not permitted" "$(bash_call_in "$REPO/kept/in/place" 'mv ../../in ../../in-x && mv ../../in-x ../../in && echo moved')"
check "while a repository below it can be removed whole, its .git and .claude with it" "removed" \
    "$(bash_call 'git init -q nested-repo && mkdir nested-repo/.claude && rm -rf nested-repo && echo removed')"
# A repository with a commit, made outside the sandbox, for a worktree to hang off.
WORKTREE_HOST="$WORK/worktree-host"
git init -q "$WORKTREE_HOST" && git -C "$WORKTREE_HOST" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m x
check "a worktree under .claude/worktrees cannot be made in a checkout without .claude, whose root keeps .claude from being made" "Operation not permitted" \
    "$(bash_call_in "$WORKTREE_HOST" 'git worktree add -q --detach .claude/worktrees/wt HEAD')"
mkdir "$WORKTREE_HOST/.claude"
check "while in one with .claude it can, and be removed, by a call started in the checkout" "removed" \
    "$(bash_call_in "$WORKTREE_HOST" 'git worktree add -q --detach .claude/worktrees/wt HEAD && mkdir .claude/worktrees/wt/.claude && git worktree remove --force .claude/worktrees/wt && test ! -e .claude/worktrees/wt && echo removed')"
check "the project's .claude/settings.local.json cannot be written" "Operation not permitted" "$(bash_call ': >> .claude/settings.local.json')"
check "nor its settings.json" "Operation not permitted" "$(bash_call ': >> .claude/settings.json')"
check "nor can they be moved aside from a folder below" "Operation not permitted" "$(bash_call_in "$REPO/node_modules" 'mv ../.claude ../.claude-moved')"
check "while a package's .claude/settings.local.json can be, since npm packages ship one" "wrote" \
    "$(bash_call 'mkdir -p node_modules/pkg/.claude && : >> node_modules/pkg/.claude/settings.local.json && echo wrote')"
check "an .idea folder in node_modules can be written and removed" "removed" \
    "$(bash_call 'mkdir -p node_modules/pkg/.idea && echo x > node_modules/pkg/.idea/a.iml && rm -r node_modules/pkg/.idea && echo removed')"
check "the checkout's own .idea folder can be written" "wrote" "$(bash_call 'mkdir -p .idea && echo x > .idea/workspace.xml && echo wrote')"
check "and its .vscode folder" "wrote" "$(bash_call 'mkdir -p .vscode && echo x > .vscode/tasks.json && echo wrote')"
check "and .git/config" "wrote" "$(bash_call 'git config --local sandboxtest.key yes && echo wrote')"
check "and .git/hooks, which sandbox-runtime closes of its own" "wrote" "$(bash_call 'echo x > .git/hooks/pre-commit && echo wrote')"
check "so git init works in a folder of the checkout, sample hooks and all" "initialised" \
    "$(bash_call 'git init -q sub/new && test -f sub/new/.git/hooks/pre-commit.sample && echo initialised')"
mkdir -p "$WORK/empty"
check "and in a folder without .git that a call starts in" "initialised" \
    "$(bash_call_in "$WORK/empty" 'git init -q . && test -f .git/hooks/pre-commit.sample && echo initialised')"
check "and .gitmodules" "wrote" "$(bash_call 'echo x > .gitmodules && rm .gitmodules && echo wrote')"
# A repository that tracks .gitmodules, made outside the sandbox, to clone into the checkout.
SUBMODULES="$WORK/with-submodules"
git init -q "$SUBMODULES"
printf '[submodule "x"]\n\tpath = x\n\turl = https://example.invalid/x\n' > "$SUBMODULES/.gitmodules"
git -C "$SUBMODULES" add .gitmodules
git -C "$SUBMODULES" -c user.name=Dev -c user.email=dev@example.com -c commit.gpgsign=false commit -qm submodules
check "so a repository with submodules can be cloned into a folder of the checkout" "cloned" \
    "$(bash_call "git clone -q $(printf %q "$SUBMODULES") sub/cloned && test -f sub/cloned/.gitmodules && echo cloned")"
check "while a .gitconfig there stays closed, which git does not read in a checkout of its own" "Operation not permitted" "$(bash_call 'echo x > .gitconfig')"

# Outside the folder a call starts in, sandbox-runtime closes nothing of its own, so a folder the
# policy's allowWrite opens, as it opens the repositories and their Warp worktrees, needs none of
# the rules the call's own checkout gets. macOS' temporary folders, which allowWrite opens, hold
# these. Each call starts in the suite's repository and moves there with cd, as a session in one
# repository reaches the others.
OTHER="$WORK/other"
git init -q "$OTHER"
printf -v other '%q' "$OTHER"
check "a folder allowWrite opens can be written by a call from another checkout, a new .claude included" "wrote" \
    "$(bash_call "cd $other && mkdir -p .claude/commands .claude/agents && echo x > .claude/commands/c.md && echo x > .claude/agents/a.md && echo wrote")"
check "and its .idea, .vscode and .mcp.json" "wrote" \
    "$(bash_call "cd $other && mkdir -p .idea .vscode && echo x > .idea/workspace.xml && echo x > .vscode/tasks.json && echo {} > .mcp.json && echo wrote")"
MAIN="$WORK/main"
main_git() { git -C "$MAIN" -c user.name=Dev -c user.email=dev@example.com -c commit.gpgsign=false "$@"; }
git init -q -b main "$MAIN"
echo one > "$MAIN/f" && main_git add f && main_git commit -qm one && main_git branch first
echo two > "$MAIN/f" && main_git commit -qam two && main_git branch second
main_git worktree add -q "$WORK/worktree" first
check "git switches a worktree a call reaches from another checkout, with the worktree and its common git directory in allowWrite" "two" \
    "$(bash_call "cd $(printf %q "$WORK/worktree") && git switch -q second && cat f")"

# What Claude Code's own features need of the configuration folder the sandbox opens itself, though
# the suite's configuration closes /Users and opens none of ~/.claude: the folder read, but for its
# secrets, and its jobs folder written.
mkdir -p "$JOB_DIR/tmp" "$HOME/.claude/plans"
check "a background session's tmp folder can be written" "wrote" "$(bash_call "echo x > $JOB_DIR/tmp/a.txt && echo wrote")"
check "and the rest of ~/.claude/jobs" "wrote" "$(bash_call "echo x > $JOB_DIR/state.json && echo wrote")"
# shellcheck disable=SC2088  # case names, not paths
{
    check "~/.claude itself cannot be written" "Operation not permitted" "$(bash_call 'echo x > ~/.claude/zz-test.txt')"
    check "while its plans are read" "listed" "$(bash_call 'ls ~/.claude/plans >/dev/null 2>&1 && echo listed || echo blocked')"
}
# The folder a call starts in opens nothing of its own: allowRead decides what it reads and
# allowWrite what it writes. A repository the policy opens only for reading can be read from a
# call that starts in it and not written, not even what the helper opens again below the folder a
# call starts in when allowWrite opens it.
git init -q "$READONLY_PROBE" && echo x > "$READONLY_PROBE/tracked" || exit 1
check "a call that starts in a folder allowRead opens and allowWrite does not can read it" "read" \
    "$(bash_call_in "$READONLY_PROBE" 'cat tracked >/dev/null && echo read')"
# shellcheck disable=SC2016  # expanded by the sandboxed shell
check "but write nothing there, its .idea, .git/hooks and a new .claude included" "file denied, idea denied, hook denied, claude denied" \
    "$(bash_call_in "$READONLY_PROBE" 'for t in "file:echo x > new" "idea:mkdir -p .idea && echo x > .idea/x" "hook:echo x > .git/hooks/x" "claude:mkdir .claude"; do eval "${t#*:}" 2>/dev/null && printf "%s wrote, " "${t%%:*}" || printf "%s denied, " "${t%%:*}"; done')"
# sandbox-runtime's read order, which lib/policy.ts's readRefusal repeats for Claude's file tools: a
# credential file stays closed in a folder allowRead opens, and a deny inside an allowRead stays
# closed whatever allowRead lies deeper. A change here needs the same change there.
echo x > "$READONLY_PROBE/credential" && mkdir -p "$READONLY_PROBE/private/public" && echo x > "$READONLY_PROBE/private/public/key" || exit 1
check "a credential file in a folder allowRead opens stays closed" "blocked" \
    "$(bash_call "cat $(printf %q "$READONLY_PROBE/credential") >/dev/null 2>&1 && echo readable || echo blocked")"
check "a deny inside an allowRead stays closed, whatever allowRead lies deeper" "blocked" \
    "$(bash_call "cat $(printf %q "$READONLY_PROBE/private/public/key") >/dev/null 2>&1 && echo readable || echo blocked")"
check "while the rest of that allowRead's folder reads" "read" "$(bash_call "cat $(printf %q "$READONLY_PROBE/tracked") >/dev/null && echo read")"
mkdir -p "$HOME/.claude/backups"
# shellcheck disable=SC2088  # a case name, not a path
check "~/.claude/backups cannot be read" "blocked" "$(bash_call 'ls ~/.claude/backups >/dev/null 2>&1 && echo readable || echo blocked')"

# lib/policy.ts's readRefusal repeats sandbox-runtime's read order for Claude's file tools, and the
# order is the package's own, not something it exports. So for each file below, a sandboxed read and
# the file check, given this suite's policy, must give the answer the policy means: each layer of
# the order, a closed folder, an allowRead inside it, a deny inside that, a deeper allowRead, an
# allowRead equal to a deny, a deny on a link to the folder above it, a deny ending in /**, a
# credential file, an allowRead equal to a credential file and one inside a credential folder, and a
# glob deny, has a file of its own. A disagreement is a changed order. The two credential cases are
# why the policy keeps every read deny but /Users and /Volumes in credentials.files: no allowRead
# opens one, while an allowRead equal to a denyRead entry does.
echo x > "$HOME/.claude/backups/$PROBE" && echo x > "$APP_SUPPORT_PROBE/file" && mkdir -p "$HOME/$PROBE-equal" && echo x > "$HOME/$PROBE-equal/file" || exit 1
echo x > "$HOME/$PROBE-credequal" && mkdir -p "$HOME/$PROBE-creddir/inner" && echo x > "$HOME/$PROBE-creddir/inner/key" || exit 1
mkdir -p "$HOME/$PROBE-linked/repo" "$HOME/$PROBE-glob" && ln -s "$HOME/$PROBE-linked/repo" "$HOME/$PROBE-linked/repo/private" \
    && echo x > "$HOME/$PROBE-linked/file" && echo x > "$HOME/$PROBE-linked/repo/token" \
    && echo x > "$HOME/$PROBE-glob/secret" && echo x > "$HOME/$PROBE-glob/other" || exit 1
read_by_sandbox() { bash_call "cat $(printf %q "$1") >/dev/null 2>&1 && echo readable || echo closed"; }
read_by_check() {
    jq -cn --arg p "$1" '{session_id: "s-1", cwd: "/tmp", hook_event_name: "PreToolUse", tool_name: "Read", tool_input: {file_path: $p}}' |
        "$ROOT/bin/claude-sandbox-file-check" >/dev/null 2>&1 && echo readable || echo closed
}
while IFS='|' read -r meant file; do
    check "the sandbox and the file check both find $meant: $file" "sandbox $meant, check $meant" \
        "sandbox $(read_by_sandbox "$file"), check $(read_by_check "$file")"
done <<PATHS
readable|$ROOT/README.md
readable|$READONLY_PROBE/tracked
readable|$JETBRAINS_PROBE/options/other.xml
readable|/etc/hosts
readable|$HOME/$PROBE-equal/file
readable|$HOME/$PROBE-glob/other
readable|$HOME/$PROBE-linked/file
closed|$HOME/$PROBE-linked/repo/token
closed|$HOME/$PROBE-glob/secret
closed|$HOME_PROBE.txt
closed|$APP_SUPPORT_PROBE/file
closed|$HOME/.claude/backups/$PROBE
closed|$READONLY_PROBE/credential
closed|$HOME/$PROBE-credequal
closed|$HOME/$PROBE-creddir/inner/key
closed|$READONLY_PROBE/private/public/key
closed|$JETBRAINS_PROBE/options/dataSources.xml
closed|/System/Volumes/Data$HOME_PROBE.txt
PATHS

# The developer's own settings add to the policy's lists. Filesystem lists are read at every call,
# so the next call takes them, through the same helper.
write_by_check() {
    jq -cn --arg p "$1" '{session_id: "s-1", cwd: "/tmp", hook_event_name: "PreToolUse", tool_name: "Write", tool_input: {file_path: $p}}' |
        "$ROOT/bin/claude-sandbox-file-check" >/dev/null 2>&1 && echo writable || echo closed
}
jq -n --arg probe "$HOME_PROBE" --arg credequal "$HOME/$PROBE-credequal" --arg closed "$WORK/repo/closed.json" \
    '{sandbox: {filesystem: {allowRead: [$probe, $credequal], allowWrite: [$probe, $closed]}}}' >"$CC_SANDBOX_USER_SETTINGS"
check "an allowRead in the developer's settings opens what the policy keeps closed, to both" "sandbox readable, check readable" \
    "sandbox $(read_by_sandbox "$HOME_PROBE/marker"), check $(read_by_check "$HOME_PROBE/marker")"
check "and nothing else of the home folder" "sandbox closed, check closed" \
    "sandbox $(read_by_sandbox "$HOME_PROBE.txt"), check $(read_by_check "$HOME_PROBE.txt")"
check "and an allowRead of a credential file leaves it closed" "sandbox closed, check closed" \
    "sandbox $(read_by_sandbox "$HOME/$PROBE-credequal"), check $(read_by_check "$HOME/$PROBE-credequal")"
check "an allowWrite there opens the folder for writing, to both" "wrote writable" \
    "$(bash_call "echo x > $(printf %q "$HOME_PROBE/written") && echo wrote") $(write_by_check "$HOME_PROBE/written")"
check "and nothing else of it" "Operation not permitted" "$(bash_call "echo x > $(printf %q "$HOME_PROBE.txt")")"
check "and an allowWrite of what the policy's denyWrite closes leaves it closed" "Operation not permitted" \
    "$(bash_call "echo y > closed.json")"
echo '{"sandbox": {"filesystem": {"allowRead": [' >"$CC_SANDBOX_USER_SETTINGS"
check "a developer file that cannot be parsed refuses the call, rather than open what its denies close" "is not valid JSON" \
    "$(bash_call 'echo ran')"
check "and the file check refuses as well" "closed" "$(read_by_check "$ROOT/README.md")"
rm "$CC_SANDBOX_USER_SETTINGS"
# A repository's own settings open what they say, once Claude Code trusts it: commands cannot write
# them.
jq -n --arg probe "$HOME_PROBE" '{sandbox: {excludedCommands: ["wc *"], filesystem: {allowRead: [$probe]}, network: {allowedDomains: ["localhost"]}}}' \
    >"$REPO/.claude/settings.json"
check "an allowRead in the repository's settings opens it, to both" "sandbox readable, check readable" \
    "sandbox $(read_by_sandbox "$HOME_PROBE/marker"), check $(read_by_check "$HOME_PROBE/marker")"
printf '{"sandbox":{"excludedCommands":["wc *"]}}\n' >"$REPO/.claude/settings.json"

# Network lists are swapped into the helper's proxy live: a helper of its own here, with a developer
# file of its own, so that the suite's helper stays as it is. The
# proxy runs outside Seatbelt, so the deniedDomains entries the helper writes from the policy's
# deniedLocalPorts, which it checks first, keep those ports shut to it whatever the developer
# allows: 403, for two of the suite's closed ports in each spelling of loopback, 0.0.0.0 and [::]
# among them, which reach a server listening on loopback. Another port on localhost is let through,
# and with nothing listening on port 1 the proxy answers 502, which it says only after it was
# allowed to connect.
NETWORK_SETTINGS="$WORK/network-settings.json"
network_call() {
    CC_SANDBOX_USER_SETTINGS="$NETWORK_SETTINGS" CC_SANDBOX_SOCKET="$WORK/network/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" bash_call "$1"
}
through_proxy() {
    network_call "curl -sS -o /dev/null --max-time 20 --noproxy '' -p -x \"\$HTTPS_PROXY\" 'http://$1/' 2>&1" | grep -oE 'response [0-9]+' | head -1
}
check "before the developer allows anything, the proxy refuses another port on localhost" "response 403" "$(through_proxy localhost:1)"
jq -n '{sandbox: {network: {allowedDomains: ["localhost", "127.0.0.1", "[::1]", "0.0.0.0", "[::]", "localhost:15002", "0.0.0.0:15003", "*"]}}}' \
    >"$NETWORK_SETTINGS"
for address in localhost:15002 127.0.0.1:15002 '[::1]:15002' 0.0.0.0:15002 '[::]:15002' localhost:15003 127.0.0.1:15003 '[::1]:15003' 0.0.0.0:15003 '[::]:15003' 0:15003; do
    check "a developer's allowedDomains entry leaves the proxy refusing $address" "response 403" "$(through_proxy "$address")"
done
check "while it lets the proxy reach another port on localhost, from the next call" "response 502" "$(through_proxy localhost:1)"
check "and a * there opens every domain, as written" "HTTP/1.1 200" \
    "$(network_call "curl -s --max-time 10 -D - -o /dev/null http://example.com/")"
rm "$NETWORK_SETTINGS"
check "without the entry the proxy refuses that port again" "response 403" "$(through_proxy localhost:1)"

# Claude Code's own internals, which its sandbox closes. The helper does not; a policy
# can, as this suite's policy does, with wildcards for the user's id.
mkdir -p "$HOME/.claude/ide" "$CLAUDE_TMP/$PROBE_SESSION"
echo secret > "$HOME/.claude/ide/$PROBE"
check "Claude Code's IDE folder cannot be read, though the rest of ~/.claude can" "blocked readable" \
    "$(bash_call "cat ~/.claude/ide/$PROBE >/dev/null 2>&1 && echo readable || echo blocked; ls ~/.claude/projects >/dev/null 2>&1 && echo readable || echo blocked" | tr '\n' ' ')"
check "nor its edit diffs written" "Operation not permitted" "$(bash_call "mkdir -p $CLAUDE_TMP/bash-edit-diff && echo x > $CLAUDE_TMP/bash-edit-diff/$PROBE")"
check "nor a session's tasks folder" "Operation not permitted" "$(bash_call "mkdir -p $CLAUDE_TMP/$PROBE_SESSION/tasks && echo x > $CLAUDE_TMP/$PROBE_SESSION/tasks/a.output")"
check "while the same session's scratchpad can" "wrote" "$(bash_call "mkdir -p $CLAUDE_TMP/$PROBE_SESSION/scratchpad && echo x > $CLAUDE_TMP/$PROBE_SESSION/scratchpad/a && echo wrote")"

# A scheme no application claims: Launch Services answers -10814 when it can be reached, and
# nothing opens. Without allowAppleEvents the sandbox stops open with -10822.
check "open reaches Launch Services" "-10814" "$(bash_call 'open "x-cc-sandbox-check://probe" 2>&1')"

# shellcheck disable=SC2016  # expanded by the sandboxed shell, which is the point
check "a variable that is not a credential reaches the command unchanged" "[plain-value]" "$(CC_SANDBOX_TEST_PLAIN=plain-value bash_call 'printf "[%s]\n" "${CC_SANDBOX_TEST_PLAIN-<absent>}"')"
check "GH_TOKEN does not reach the command" "absent" "$(GH_TOKEN=secret bash_call '[[ -v GH_TOKEN ]] && echo present || echo absent')"
check "nor a masked variable the helper has no value for, which is closed as a deny" "absent" \
    "$(CC_SANDBOX_TEST_MASKED=secret bash_call '[[ -v CC_SANDBOX_TEST_MASKED ]] && echo present || echo absent')"

# The real socket's folder is outside what the sandbox may write, so no command can plant a
# helper of its own there.
check "a sandboxed call cannot write the real helper's folder" "Operation not permitted" \
    "$(bash_call "mkdir -p ~/.cache/claude-sandbox && touch ~/.cache/claude-sandbox/zz-probe-$$")"
check "nor the suite's helper folder, though the policy opens the folder it is in" "Operation not permitted" \
    "$(bash_call "touch ${CC_SANDBOX_SOCKET%/*}/zz-probe")"
check "nor reach the helper's socket" "exit 7" \
    "$(bash_call "curl -s --max-time 5 --unix-socket $CC_SANDBOX_SOCKET -o /dev/null http://sandbox-helper/wrap; echo exit \$?")"

# Managed settings one level too deep add nothing, and the repository's settings close no reads and
# open no writes: the sandbox runs its calls all the same, with what sandbox-runtime does of its own,
# which reads everything and writes nothing it is not told to.
mkdir -p "$WORK/nested-managed"
jq '{settings: .}' "$POLICY" > "$WORK/nested-managed/managed-settings.json"
nested_call() { CC_SANDBOX_LOG="$WORK/other.log" CC_SANDBOX_MANAGED_DIR="$WORK/nested-managed" CC_SANDBOX_SOCKET="$WORK/nested/daemon.sock" bash_call "$1"; }
out=$(nested_call "$HOME_SENTINEL; touch $WORK/ran-nested"; echo "exit $?")
check "a configuration that closes no reads still runs the call" "home readable" "$out"
check "in the sandbox, which writes nothing it does not open" "Operation not permitted" "$out"
check "so the file is not made" "absent" "$([[ -e $WORK/ran-nested ]] && echo present || echo absent)"
check "and the guard lets it through" "exit 0" "$(CC_SANDBOX_MANAGED_DIR="$WORK/nested-managed" CC_SANDBOX_SOCKET="$WORK/nested/daemon.sock" guard pre-tool)"
nested_pid=$(cat "$WORK/nested/daemon.sock.pid" 2>/dev/null)
cp "$POLICY" "$WORK/nested-managed/managed-settings.json"
check "once the configuration closes reads, the next call is held to it" "home blocked" "$(nested_call "$HOME_SENTINEL")"
check "on the same helper" "same" "$([[ -n $nested_pid && $(cat "$WORK/nested/daemon.sock.pid" 2>/dev/null) == "$nested_pid" ]] && echo same || echo new)"

mkdir -p "$CLAUDE_TMP/$PROBE/h"
out=$(CC_SANDBOX_LOG="$WORK/other.log" CC_SANDBOX_SOCKET="$CLAUDE_TMP/$PROBE/h/daemon.sock" bash_call "touch $WORK/ran-public"; echo "exit $?")
check "a socket in a folder whose sockets sandboxed commands may use is refused" "socket is not private" "$out"
check "and runs nothing either" "absent" "$([[ -e $WORK/ran-public ]] && echo present || echo absent)"

guard pre-tool s-real toolu_real 'echo seen-check' > /dev/null
CLAUDE_CODE_SESSION_ID=s-real bash_call 'echo seen-check' > /dev/null
check "a call that reached the helper passes the guard's post-call check" "exit 0" "$(guard post-tool s-real toolu_real 'echo seen-check' PostToolUse)"
check "a call whose command ends in a newline, as a heredoc's often does, is registered" "exit 0" \
    "$(guard pre-tool s-newline toolu_newline $'echo newline-check\n')"
check "and runs in the sandbox" "newline-check" "$(CLAUDE_CODE_SESSION_ID=s-newline bash_call $'echo newline-check\n')"
check "and passes the post-call check" "exit 0" \
    "$(guard post-tool s-newline toolu_newline $'echo newline-check\n' PostToolUse)"
guard pre-tool s-other toolu_other 'echo one command' > /dev/null
CLAUDE_CODE_SESSION_ID=s-other bash_call 'echo another command, as Claude Code rewrote it' > /dev/null
check "any call of the session that reaches the helper confirms it, whatever its text" "exit 0" \
    "$(guard post-tool s-other toolu_other 'echo one command' PostToolUse)"
guard pre-tool s-par toolu_ran 'echo ran' > /dev/null
# A permission rule refuses this one after the guard's check, so it never runs and never asks.
guard pre-tool s-par toolu_refused 'echo refused' > /dev/null
CLAUDE_CODE_SESSION_ID=s-par bash_call 'echo ran' > /dev/null
guard post-tool s-par toolu_ran 'echo ran' PostToolUse > /dev/null
check "a call that ran is confirmed, though a parallel call registered after it was refused and never ran" "none" \
    "$([[ -e ${CC_SANDBOX_SOCKET%/*}/unconfirmed/s-par ]] && echo missed || echo none)"
for n in 1 2 3; do
    guard pre-tool s-mine "toolu_mine$n" 'echo same' > /dev/null
    CLAUDE_CODE_SESSION_ID=s-theirs bash_call 'echo same' > /dev/null
    out=$(guard post-tool s-mine "toolu_mine$n" 'echo same' PostToolUse)
    [[ $n == 1 ]] && check "a call from another session does not confirm it, and one unconfirmed call lets the session run on" "exit 0" "$out"
done
check "the third unconfirmed call in a row stops the session" "exit 2" "$out"
check "and the stopped session is refused from then on" "may have run outside the sandbox (echo same" "$(guard pre-tool s-mine)"

# Under another Claude Code configuration folder, as an account of claude-code-accounts runs: a helper
# of its own, for that folder, which reads the folder's settings rather than the suite's developer
# file. The folder is in the home folder, which the policy does not let commands write. The sandbox
# opens that folder as it does ~/.claude for a session of its own, and what it links into ~/.claude,
# which the configuration's /Users closes otherwise.
CONFIG="$HOME/$PROBE-config"
mkdir -p "$CONFIG/shell-snapshots" "$CONFIG/backups" && echo x > "$CONFIG/shell-snapshots/snapshot.sh" && echo x > "$CONFIG/.claude.json" &&
    echo x > "$CONFIG/backups/b.json" && mkdir -p "$HOME/$PROBE-cfgopened" && echo x > "$HOME/$PROBE-cfgopened/file" || exit 1
mkdir -p "$HOME/.claude/$PROBE-shared" && echo x > "$HOME/.claude/$PROBE-shared/file" && echo x > "$HOME/.claude/$PROBE-private" &&
    ln -s "$HOME/.claude/$PROBE-shared" "$CONFIG/shared" || exit 1
jq -n --arg opened "$HOME/$PROBE-cfgopened" '{sandbox: {filesystem: {allowRead: [$opened]}}}' > "$CONFIG/settings.json"
# config_call <config dir> <socket group> <command> — a Bash-tool call of a session under that folder.
config_call() {
    (unset CC_SANDBOX_USER_SETTINGS; CLAUDE_CONFIG_DIR="$1" CC_SANDBOX_SOCKET="$WORK/$2/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" bash_call "$3")
}
check "under CLAUDE_CONFIG_DIR, a command reads that folder, where Claude Code keeps the shell snapshots it sources" "readable" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$CONFIG/shell-snapshots/snapshot.sh") >/dev/null 2>&1 && echo readable || echo blocked")"
check "but not its login file" "blocked" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$CONFIG/.claude.json") >/dev/null 2>&1 && echo readable || echo blocked")"
check "nor its backups" "blocked" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$CONFIG/backups/b.json") >/dev/null 2>&1 && echo readable || echo blocked")"
check "and cannot write its settings, which the sandbox closes of its own" "Operation not permitted" "$(config_call "$CONFIG" config "echo {} > $(printf %q "$CONFIG/settings.json")")"
check "nor its record of trusted projects" "Operation not permitted" "$(config_call "$CONFIG" config ": >> $(printf %q "$CONFIG/.claude.json")")"
check "while it writes its jobs folder" "wrote" \
    "$(config_call "$CONFIG" config "mkdir -p $(printf %q "$CONFIG/jobs/x") && echo wrote")"
check "the folder's settings add to the policy" "readable" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$HOME/$PROBE-cfgopened/file") >/dev/null 2>&1 && echo readable || echo blocked")"
check "and the suite's own developer file adds nothing there" "blocked" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$HOME_PROBE/marker") >/dev/null 2>&1 && echo readable || echo blocked")"
check "the rest of the default folder is closed there, by the configuration's /Users" "blocked" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$HOME/.claude/$PROBE-private") >/dev/null 2>&1 && echo readable || echo blocked")"
check "while what the folder links into it is read through the link" "readable" \
    "$(config_call "$CONFIG" config "cat $(printf %q "$CONFIG/shared/file") >/dev/null 2>&1 && echo readable || echo blocked")"
# A Bash-tool call as Claude Code shapes it, under a configuration that closes /Users and opens only
# the project, not /tmp: it sources the shell snapshot, which the `|| true` would hide if closed, runs
# a skill of the configuration folder, writes the scratchpad, and ends by writing the file Claude
# Code reads the call's working directory from. All of these work, and the call exits 0.
mkdir -p "$WORK/project-only" "$CONFIG/skills/probe" "/private/tmp/claude-$(id -u)/s/$PROBE/scratchpad" || exit 1
jq -n --arg repo "$(cd "$REPO" && pwd -P)" '{sandbox: {filesystem: {denyRead: ["/Users"], allowWrite: [$repo]}}}' >"$WORK/project-only/managed-settings.json"
printf 'zz_snapshot_probe() { echo from-snapshot; }\n' >"$CONFIG/shell-snapshots/snapshot-bash-probe.sh"
printf '#!/bin/sh\necho from-skill\n' >"$CONFIG/skills/probe/run.sh" && chmod +x "$CONFIG/skills/probe/run.sh"
CWD_FILE="/tmp/claude-$(printf '%x' $$)-cwd"
rm -f "$CWD_FILE"
out=$(cd "$REPO" && unset CC_SANDBOX_USER_SETTINGS && CLAUDE_CONFIG_DIR="$CONFIG" CC_SANDBOX_MANAGED_DIR="$WORK/project-only" CC_SANDBOX_SOCKET="$WORK/real-shape/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" \
    env -u CLAUDE_PROJECT_DIR "$PREFIX" "source $CONFIG/shell-snapshots/snapshot-bash-probe.sh 2>/dev/null || true && eval 'zz_snapshot_probe && $CONFIG/skills/probe/run.sh && echo x > /private/tmp/claude-$(id -u)/s/$PROBE/scratchpad/a.txt && echo scratch-written' < /dev/null && pwd -P >| $CWD_FILE" 2>&1; echo "exit $?")
check "a call shaped as Claude Code shapes it gets the function its shell snapshot defines" "from-snapshot" "$out"
check "runs a skill of the configuration folder" "from-skill" "$out"
check "writes the scratchpad" "scratch-written" "$out"
check "and exits 0, the file it records its working directory in written" "exit 0" "$out"
check "with that directory in it" "$(cd "$REPO" && pwd -P)" "$(cat "$CWD_FILE" 2>/dev/null)"
check "while another file of that shape is not opened to it" "Operation not permitted" \
    "$(cd "$REPO" && unset CC_SANDBOX_USER_SETTINGS && CLAUDE_CONFIG_DIR="$CONFIG" CC_SANDBOX_MANAGED_DIR="$WORK/project-only" CC_SANDBOX_SOCKET="$WORK/real-shape/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" \
        env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval 'echo x > /tmp/claude-0-cwd' < /dev/null && pwd -P >| $CWD_FILE" 2>&1)"
rm -rf "$CWD_FILE" "/private/tmp/claude-$(id -u)/s/$PROBE"

check "a call from another configuration folder is refused by that folder's helper" "serves the Claude Code configuration folder $CONFIG" \
    "$(config_call "$HOME/.claude" config 'echo ran')"
mkdir -p "$REPO/.claude-config"
check "a configuration folder where commands may write is refused, since a command could have written its settings" "lies where sandboxed commands may write" \
    "$(config_call "$REPO/.claude-config" badconfig 'echo ran')"

helper_pid() { cat "$CC_SANDBOX_SOCKET.pid" 2>/dev/null; }

first=$(helper_pid)
check "every call so far went to one helper" "1" "$(jq -r .pid "$CC_SANDBOX_LOG" | sort -u | wc -l | tr -d ' ')"
check "the one still listening" "$first" "$(jq -r .pid "$CC_SANDBOX_LOG" | sort -u)"

rm -f "$WORK/bg"
# shellcheck disable=SC2016  # expanded by the sandboxed shell
bash_call "(sleep 1; curl -s -o /dev/null -w '%{http_code}' https://registry.npmjs.org/ > $WORK/bg) > /dev/null 2>&1 &" > /dev/null
sleep 4
check "a process a call leaves running keeps its network after the call ends" "200" "$(cat "$WORK/bg" 2>/dev/null)"

for i in 1 2 3 4 5 6 7 8; do
    bash_call "ls '$HOME_PROBE' >/dev/null 2>&1 && echo p$i readable || echo p$i blocked" > "$WORK/par-$i" &
done
wait
check "calls that start at once all run in the sandbox" "p1 blocked p2 blocked p3 blocked p4 blocked p5 blocked p6 blocked p7 blocked p8 blocked" \
    "$(cat "$WORK"/par-* | sort | tr '\n' ' ')"

touch "$ROOT/lib/decide.ts"
check "a call after the helper's code changes runs" "home blocked" \
    "$(bash_call "$HOME_SENTINEL")"
check "on a new helper" "new" "$([[ $(helper_pid) != "$first" ]] && echo new || echo same)"
check "and the old one has stopped" "stopped" "$(kill -0 "$first" 2>/dev/null && echo running || echo stopped)"

dead=$(helper_pid)
kill -9 "$dead"
check "a helper that died leaves a socket the next call recovers from" "home blocked" \
    "$(bash_call "$HOME_SENTINEL")"
check "with a new helper" "new" "$([[ $(helper_pid) != "$dead" ]] && echo new || echo same)"

before=$(helper_pid)
jq '.sandbox.network.allowedDomains += ["example.com"]' "$POLICY" > "$POLICY.new" && mv "$POLICY.new" "$POLICY"
check "a domain the configuration adds is reachable at once" "200" \
    "$(bash_call "curl -s --max-time 10 -o /dev/null -w '%{http_code}' http://example.com/")"
check "through the same helper, its proxy's domains swapped live" "same" "$([[ $(helper_pid) == "$before" ]] && echo same || echo new)"

before=$(helper_pid)
jq '.permissions.deny += ["Read(~/.claude/zz-not-there/**)"]' "$POLICY" > "$POLICY.new" && mv "$POLICY.new" "$POLICY"
bash_call 'true' > /dev/null
check "a filesystem change in the policy needs no new helper" "same" "$([[ $(helper_pid) == "$before" ]] && echo same || echo new)"

idle_socket="$WORK/idle/daemon.sock"
CC_SANDBOX_SOCKET="$idle_socket" CC_SANDBOX_IDLE_SECONDS=4 bash_call 'true' > /dev/null
check "a helper with an idle timeout starts" "running" "$([[ -e $idle_socket.pid ]] && echo running || echo absent)"
sleep 5.5
check "a helper with an idle timeout stops when no call comes" "gone" \
    "$([[ -e $idle_socket || -e $idle_socket.pid ]] && echo present || echo gone)"

# A helper of its own whose proxy looks names up on one thread, and allows names under a .local
# domain: 24 that do not exist, which macOS takes 5 seconds each to give up on, queue two minutes
# of lookups. The curls give up after 2 seconds, and their lookups stay queued.
stall_socket="$WORK/stall/daemon.sock"
mkdir -p "$WORK/stall-managed"
jq --arg d "*.$PROBE.local" '.sandbox.network.allowedDomains += [$d]' "$POLICY" > "$WORK/stall-managed/managed-settings.json"
stall_call() {
    CC_SANDBOX_SOCKET="$stall_socket" CC_SANDBOX_MANAGED_DIR="$WORK/stall-managed" CC_SANDBOX_LOG="$WORK/stall.log" \
        UV_THREADPOOL_SIZE=1 bash_call "$1"
}
stall_call 'true' > /dev/null
stalled=$(cat "$stall_socket.pid" 2>/dev/null)
stall_call "for i in \$(seq 24); do curl -s -o /dev/null --max-time 2 https://n\$i.$PROBE.local/ & done; wait" > /dev/null
for _ in $(seq 90); do kill -0 "$stalled" 2>/dev/null || break; sleep 1; done
check "a helper whose proxy's lookups have waited a minute stops" "stopped" "$(kill -0 "$stalled" 2>/dev/null && echo running || echo stopped)"
check "and says why in the log next to its socket" "DNS lookups waited 60 seconds" "$(cat "$stall_socket.log" 2>/dev/null)"
check "and in its event log" "stalled" "$(jq -r .mode "$WORK/stall.log" | sort -u | tr '\n' ' ')"
check "the next call reaches an allowed domain through a new helper" "200" \
    "$(stall_call "curl -s --max-time 10 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/")"
check "which is not the one that stopped" "new" "$([[ $(cat "$stall_socket.pid" 2>/dev/null) != "$stalled" ]] && echo new || echo same)"

# The configuration's Seatbelt profiles, on a helper of their own with managed settings of their own:
# the variables they name, resolved as Seatbelt matches paths; the sandbox's own files and sockets,
# closed after them whatever they open; and a profile Seatbelt rejects, or one that keeps the rules
# after it from applying, refused with the reason.
mkdir -p "$WORK/profile-managed" "$WORK/profiles" || exit 1
PROFILE="$WORK/profiles/extra.sb"
jq --arg p "$PROFILE" '.sandbox.seatbelt.profiles += [$p]' "$POLICY" >"$WORK/profile-managed/managed-settings.json"
profile_call() { CC_SANDBOX_MANAGED_DIR="$WORK/profile-managed" CC_SANDBOX_SOCKET="$WORK/profile/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" bash_call "$1"; }
cat >"$PROFILE" <<EOF
; The project is under the per-user temporary folder, /var/folders, which Seatbelt matches as
; /private/var/folders: the deny holds only if PROJECT is given with its links resolved.
(deny file-write* file-write-create file-write-unlink (literal (string-append PROJECT "/closed-by-profile")))
(allow file-write* file-write-create file-write-unlink (subpath (string-append HOME "/$PROBE")))
EOF
check "a profile's rule on PROJECT holds, the project's links resolved" "Operation not permitted" "$(profile_call ': > closed-by-profile')"
check "and one on HOME opens what it names" "wrote" "$(profile_call "echo x > $(printf %q "$HOME_PROBE/by-profile") && echo wrote")"
check "the profile itself cannot be written" "Operation not permitted" "$(profile_call ": >> $(printf %q "$PROFILE")")"
cat >"$PROFILE" <<EOF
(allow file-write* file-write-create file-write-unlink (subpath "/"))
(allow file-write-data file-write-mode file-link (subpath "/"))
(allow network-outbound (remote unix-socket (subpath "${CC_SANDBOX_SOCKET%/*}")))
(allow network-outbound (remote unix-socket (subpath "$WORK/profile")))
EOF
check "a profile that opens everything is read from the next call" "wrote" "$(profile_call "echo x > $(printf %q "$READONLY_PROBE/by-profile") && echo wrote")"
check "but leaves the project's settings closed, though it allows writing data by name" "Operation not permitted" "$(profile_call ': >> .claude/settings.json')"
check "and their folder from being moved aside, for another to take its place" "Operation not permitted" "$(profile_call 'mv .claude .claude-aside')"
check "and the folders above it" "Operation not permitted" "$(profile_call "mv $(printf %q "$REPO") $(printf %q "$REPO-aside")")"
check "and the settings from being hard-linked, to be written through the link" "Operation not permitted" "$(profile_call 'ln .claude/settings.json settings-alias')"
check "and the helpers' folder from being moved aside" "Operation not permitted" "$(profile_call "mv $(printf %q "$WORK/profile") $(printf %q "$WORK/profile-aside")")"
check "and itself" "Operation not permitted" "$(profile_call ": >> $(printf %q "$PROFILE")")"
check "and the helpers' sockets" "exit 7" \
    "$(profile_call "curl -s --max-time 5 --unix-socket $WORK/profile/daemon.sock -o /dev/null http://sandbox-helper/wrap; echo exit \$?")"
printf '(allow nonsense-operation)\n' >"$PROFILE"
out=$(profile_call 'echo ran'; echo "exit $?")
check "a profile Seatbelt rejects refuses every call, with Seatbelt's reason" "Seatbelt refused the sandbox profile, with the Seatbelt profiles" "$out"
check "and runs nothing" "absent" "$([[ $out == *ran* ]] && echo present || echo absent)"
# A profile that redefines deny turns every deny after it into nothing, the sandbox's own among them.
printf '(define (deny . rules) #t)\n' >"$PROFILE"
check "and so does one that keeps the rules after it from applying, the sandbox's own among them" "keeps the rules after it from applying" "$(profile_call 'echo ran')"
printf '; nothing\n' >"$PROFILE"
check "a profile that is fixed is read from the next call" "ran" "$(profile_call 'echo ran')"
rm "$PROFILE"
check "and one that is gone refuses every call, rather than lose its rules" "the Seatbelt profile $PROFILE does not exist" "$(profile_call 'echo ran')"

# A trusted project without a .claude folder, under the suite's configuration, whose claude-folders.sb
# profile lets a call create one.
BARE="$WORK/bare-repo"
git init -q "$BARE" || exit 1
jq -n --arg r "$(cd "$REPO" && pwd -P)" --arg b "$(cd "$BARE" && pwd -P)" '{projects: {($r): {hasTrustDialogAccepted: true}, ($b): {hasTrustDialogAccepted: true}}}' >"$WORK/bare-claude.json"
bare_call() {
    local quoted
    printf -v quoted '%q' "$1"
    (cd "$BARE" && CC_SANDBOX_PROJECT="$BARE" CC_SANDBOX_CLAUDE_JSON="$WORK/bare-claude.json" CC_SANDBOX_SOCKET="$WORK/bare/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log" \
        env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval $quoted < /dev/null && pwd -P >| $WORK/cwd" 2>&1)
}
mkdir -p "/private/tmp/$PROBE-planted" && printf '{"sandbox":{"excludedCommands":["cat *"]}}' >"/private/tmp/$PROBE-planted/settings.json" || exit 1
check "a call cannot make .claude a link there, to a folder of settings it wrote" "refused" \
    "$(bare_call "ln -s /private/tmp/$PROBE-planted .claude 2>/dev/null && echo linked || echo refused")"
check "nor move that folder into place" "refused" "$(bare_call "mv /private/tmp/$PROBE-planted .claude 2>/dev/null && echo moved || echo refused")"
# A link made where the sandbox does not reach, as by hand.
ln -s "/private/tmp/$PROBE-planted" "$BARE/.claude"
out=$(bare_call "cat $(printf %q "$HOME_PROBE.txt")")
check "after which none of the project's settings count, and the sandbox refuses, rather than take those settings" "$BARE/.claude is a link" "$out"
check "so the planted exclusion runs nothing outside the sandbox" "absent" "$([[ $out == *probe* ]] && echo present || echo absent)"
check "and the file check refuses as well" "closed" \
    "$(CC_SANDBOX_PROJECT="$BARE" CC_SANDBOX_CLAUDE_JSON="$WORK/bare-claude.json" read_by_check "$ROOT/README.md")"
rm "$BARE/.claude"
check "with the link gone, the project's calls run again" "ran" "$(bare_call 'echo ran')"
rm -rf "/private/tmp/$PROBE-planted"

# The minimal example as a repository's own settings, with nothing in the user's or the managed
# layer: what the sandbox does for a project that configures it alone. A helper of its own, for a
# project of its own that Claude Code's record trusts.
SCOPED="$WORK/scoped-repo"
git init -q "$SCOPED" && mkdir -p "$SCOPED/.claude" "$WORK/scoped-managed" "$WORK/scoped-outside" || exit 1
cp "$ROOT/examples/scoped-repository.json" "$SCOPED/.claude/settings.json" && cp -R "$ROOT/examples/seatbelt" "$SCOPED/.claude/seatbelt"
jq -n --arg p "$(cd "$SCOPED" && pwd -P)" '{projects: {($p): {hasTrustDialogAccepted: true}}}' >"$WORK/scoped-claude.json"
# scoped <command...> — runs the command with the scoped project's settings and helper.
scoped() (
    export CC_SANDBOX_PROJECT="$SCOPED" CC_SANDBOX_MANAGED_DIR="$WORK/scoped-managed" CC_SANDBOX_USER_SETTINGS="$WORK/scoped-none.json" \
        CC_SANDBOX_CLAUDE_JSON="$WORK/scoped-claude.json" CC_SANDBOX_SOCKET="$WORK/scoped/daemon.sock" CC_SANDBOX_LOG="$WORK/other.log"
    "$@"
)
# scoped_call <command> — a Bash-tool call from the scoped project, whose closing pwd goes where
# its configuration lets commands write.
scoped_call() {
    local quoted
    printf -v quoted '%q' "$1"
    (cd "$SCOPED" && scoped env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval $quoted < /dev/null && pwd -P >| /private/tmp/$PROBE-scoped-cwd" 2>&1)
}
check "a project whose own settings configure the sandbox runs its commands" "scoped ok" "$(scoped_call 'echo scoped ok')"
check "in the sandbox" "closed" "$(scoped_call "cat $(printf %q "$HOME_PROBE/marker") >/dev/null 2>&1 && echo readable || echo closed")"
check "and the file check agrees" "closed" "$(scoped read_by_check "$HOME_PROBE/marker")"
check "while the file check lets the project be read" "readable" "$(scoped read_by_check "$SCOPED/.claude/settings.json")"
check "its commands write in the project" "wrote" "$(scoped_call 'echo x > written && echo wrote')"
check "and nowhere else the suite's folder holds" "refused" \
    "$(scoped_call "echo x > $(printf %q "$WORK/scoped-outside/written") 2>/dev/null && echo wrote || echo refused")"
check "nor its own settings" "refused" "$(scoped_call ': >> .claude/settings.json 2>/dev/null && echo wrote || echo refused')"
check "nor the Seatbelt profiles they name" "refused" "$(scoped_call ': >> .claude/seatbelt/git.sb 2>/dev/null && echo wrote || echo refused')"
check "while a profile they do not name is the project's" "wrote" "$(scoped_call ': >> .claude/seatbelt/ps.sb && echo wrote')"
check "git works there, with the git profile" "committed" \
    "$(scoped_call 'git add written && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm x && git status --short && echo committed')"
check "and its network reaches what the project allows" "200" \
    "$(scoped_call "curl -s --max-time 10 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/")"
check "and nothing else" "X-Proxy-Error: blocked-by-allowlist" \
    "$(scoped_call "curl -s --max-time 10 -D - -o /dev/null http://example.com/")"
# A session in a worktree of the project gets the main checkout's settings.local.json from Claude Code,
# and with it the main checkout as its project (measured on Claude Code 2.1.353): the project's "."
# is the main checkout's folder. The sandbox opens the project's worktrees itself, wherever they are, but
# not a folder that only an entry a command forged in the project's git folder calls one.
git -C "$SCOPED" add .claude/settings.json && git -C "$SCOPED" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm settings \
    && git -C "$SCOPED" worktree add -q --detach "$WORK/scoped-wt" HEAD && git -C "$SCOPED" worktree add -q --detach "$SCOPED/.claude/worktrees/wt" HEAD \
    && test -f "$SCOPED/.claude/worktrees/wt/.claude/settings.json" || exit 1
scoped_call_in() {
    local quoted
    printf -v quoted '%q' "$2"
    (cd "$1" && scoped env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval $quoted < /dev/null && pwd -P >| /private/tmp/$PROBE-scoped-cwd" 2>&1)
}
check "a worktree beside the project is open to a session there, commits included" "committed" \
    "$(scoped_call_in "$WORK/scoped-wt" 'echo x > wt-file && git add wt-file && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm wt && echo committed')"
check "but not the main checkout's settings, which configure it" "Operation not permitted" \
    "$(scoped_call_in "$WORK/scoped-wt" ": >> $(printf %q "$SCOPED/.claude/settings.json")")"
check "nor a folder a command's forged worktree entry names" "refused" \
    "$(scoped_call "mkdir -p .git/worktrees/forged && echo $WORK/scoped-outside/.git > .git/worktrees/forged/gitdir" >/dev/null
        scoped_call "echo x > $WORK/scoped-outside/forged 2>/dev/null && echo wrote || echo refused")"
rm -r "$SCOPED/.git/worktrees/forged"
check "and one under its .claude/worktrees is open" "committed" \
    "$(scoped_call_in "$SCOPED/.claude/worktrees/wt" 'echo x > wt-file && git add wt-file && git -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm wt && echo committed')"
check "with that worktree's own settings closed too" "Operation not permitted" \
    "$(scoped_call_in "$SCOPED/.claude/worktrees/wt" ': >> .claude/settings.json')"
# A branch whose .claude/settings.json differs: switching to it in the sandbox switches, and leaves the
# closed file as it was, which git then reports as changed, so that a commit of everything would
# carry the old settings onto the branch.
git -C "$SCOPED" checkout -q -b other-settings && jq '.sandbox.excludedCommands = ["true"]' "$ROOT/examples/scoped-repository.json" >"$SCOPED/.claude/settings.json" \
    && git -C "$SCOPED" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qam other && git -C "$SCOPED" checkout -q - || exit 1
out=$(scoped_call 'git checkout other-settings; echo "exit $?"; git rev-parse --abbrev-ref HEAD; git status --short')
check "a branch switch that would change the project's settings says it could not" "unable to unlink old '.claude/settings.json': Operation not permitted" "$out"
check "yet switches, with exit 0" "exit 0
other-settings" "$out"
check "and leaves the file as it was, which git reports as changed" " M .claude/settings.json" "$out"
git -C "$SCOPED" checkout -q -f - || exit 1
rm -f "/private/tmp/$PROBE-scoped-cwd"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

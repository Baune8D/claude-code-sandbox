#!/usr/bin/env bash

# Suite for claude-sandbox-prefix, without a sandbox:
#
#     bash test/prefix.test.sh
#
# The prefix is copied into a layout whose lib/daemon.ts is test/fake-daemon.ts, a helper with
# the real socket protocol that runs each call as written and logs what it was asked. So a case
# can tell a call the prefix handed to the helper from one it ran itself, and the prefix finds
# its helper the way it does when installed. Each group of cases gets a socket of its own,
# because a helper keeps the environment of the call that started it.

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0
WORK="$(mktemp -d)"
cleanup() {
    for pid in "$WORK"/*/daemon.sock.pid; do [[ -f $pid ]] && kill "$(cat "$pid")" 2>/dev/null; done
    rm -rf "$WORK"
}
trap cleanup EXIT

mkdir -p "$WORK/copy/bin" "$WORK/copy/lib" "$WORK/elsewhere"
cp "$ROOT/bin/claude-sandbox-prefix" "$WORK/copy/bin/"
cp "$ROOT/test/fake-daemon.ts" "$WORK/copy/lib/daemon.ts"
cp "$ROOT/lib/daemon-process.ts" "$ROOT/lib/helper-client.sh" "$WORK/copy/lib/"
printf '{"type":"module"}\n' > "$WORK/copy/package.json"
PREFIX="$WORK/copy/bin/claude-sandbox-prefix"
ln -s "$PREFIX" "$WORK/elsewhere/claude-sandbox-prefix"

export FAKE_HELPER_LOG="$WORK/helper.log"
: > "$FAKE_HELPER_LOG"
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CC_SANDBOX_DAEMON CLAUDE_CONFIG_DIR
TAIL="&& pwd -P >| $WORK/cwd"

# exactly <name> <expected> <actual>
exactly() {
    if [[ $3 == "$2" ]]; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n  expected exactly: %s\n  got:              %s\n' "$1" "$2" "$3"
    fi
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

asked() { wc -l < "$FAKE_HELPER_LOG" | tr -d ' '; }
last_request() { tail -n 1 "$FAKE_HELPER_LOG"; }

# As Claude Code runs a Bash-tool call (no CLAUDE_PROJECT_DIR) or a hook (with it), against
# the helper on socket group $GROUP.
GROUP=main
bash_call() { CC_SANDBOX_SOCKET="$WORK/$GROUP/daemon.sock" env -u CLAUDE_PROJECT_DIR -u __CLAUDE_CC_COMMAND_TEXT "$PREFIX" "$1" 2>&1; }
hook() { CC_SANDBOX_SOCKET="$WORK/$GROUP/daemon.sock" CLAUDE_PROJECT_DIR="$WORK" env -u __CLAUDE_CC_COMMAND_TEXT "$PREFIX" "$1" 2>&1; }

check "a Bash-tool call runs what the helper replies" "hi" "$(bash_call "eval 'echo hi' < /dev/null $TAIL")"
exactly "the helper starts on the first call" "1" "$(asked)"
check "and is told the working directory" "\"cwd\":\"$PWD\"" "$(last_request)"
check "and that no command text was carried" '"commandText":null' "$(last_request)"
check "the call's exit code comes back" "exit 7" "$(bash_call "eval 'exit 7' < /dev/null $TAIL"; echo "exit $?")"
exactly "a later call reuses the helper" "1" "$(jq -r .pid "$FAKE_HELPER_LOG" | sort -u | wc -l | tr -d ' ')"

# bash sources ~/.bashrc when its stdin is a socket and the shell level is below 2, taking itself
# for a shell rshd started. Claude Code's calls get a socket as stdin, and a Claude Code started
# without a shell, by an IDE, has no SHLVL, so without the prefix's SHLVL every call would source a
# ~/.bashrc, which the sandbox closes, and print its refusal.
mkdir -p "$WORK/rc-home" && echo 'echo bashrc-ran >&2' > "$WORK/rc-home/.bashrc"
rc_out=$(cd "$WORK" && env -i HOME="$WORK/rc-home" PATH="$PATH" CC_SANDBOX_SOCKET="$WORK/rc/daemon.sock" FAKE_HELPER_LOG="$FAKE_HELPER_LOG" \
    python3 -I -c 'import socket, subprocess, sys
a, b = socket.socketpair()
r = subprocess.run(sys.argv[1:], stdin=a, capture_output=True, text=True)
print(r.stdout + r.stderr)' "$PREFIX" "eval 'echo ran' < /dev/null $TAIL")
check "a call with a socket as stdin and no SHLVL runs" "ran" "$rc_out"
check "without sourcing ~/.bashrc" "absent" "$([[ $rc_out == *bashrc-ran* ]] && echo present || echo absent)"

# The session's Claude Code configuration folder goes with every call, for the helper to check
# against the one it serves: CLAUDE_CONFIG_DIR without a trailing slash, or ~/.claude.
CLAUDE_CONFIG_DIR='' bash_call "eval 'true' < /dev/null $TAIL" > /dev/null
check "a call names ~/.claude as its configuration folder when CLAUDE_CONFIG_DIR is empty" "\"configDir\":\"$HOME/.claude\"" "$(last_request)"
CLAUDE_CONFIG_DIR="$HOME/.claude-other/" bash_call "eval 'true' < /dev/null $TAIL" > /dev/null
check "and the folder CLAUDE_CONFIG_DIR names, without its trailing slash" "\"configDir\":\"$HOME/.claude-other\"" "$(last_request)"

# Each project of each configuration folder has a socket of its own, so a session of another project
# or account reaches a helper with that one's configuration and proxy.
# shellcheck source=SCRIPTDIR/../lib/helper-client.sh
. "$ROOT/lib/helper-client.sh"
socket_a=$(helper_socket "$HOME/.claude-a" /work/app)
check "a project's socket is in the helper folder" "$HOME/.cache/claude-sandbox/" "$socket_a"
name_a=$(basename "$socket_a")
exactly "and named by a short checksum, since a socket path holds at most 104 bytes" "11" "${#name_a}"
check "another configuration folder has another socket" "different" "$([[ $(helper_socket "$HOME/.claude-b" /work/app) != "$socket_a" ]] && echo different || echo same)"
check "and so does another project" "different" "$([[ $(helper_socket "$HOME/.claude-a" /work/other) != "$socket_a" ]] && echo different || echo same)"
exactly "the same pair always the same one" "$socket_a" "$(helper_socket "$HOME/.claude-a" /work/app)"
exactly "a trailing slash names the same folder" "$HOME/.claude-a" "$(CLAUDE_CONFIG_DIR="$HOME/.claude-a//" helper_config_dir)"
mkdir -p "$WORK/proj/sub" "$WORK/plain/sub" && git init -q "$WORK/proj"
PROJ=$(cd "$WORK/proj" && pwd -P)
exactly "the project of a folder in a repository is the repository's root" "$PROJ" "$(env -u CC_SANDBOX_PROJECT bash -c '. "$1"; helper_project "$2"' _ "$ROOT/lib/helper-client.sh" "$WORK/proj/sub")"
exactly "outside one, the folder itself, its links resolved" "$(cd "$WORK/plain/sub" && pwd -P)" "$(env -u CC_SANDBOX_PROJECT bash -c '. "$1"; helper_project "$2"' _ "$ROOT/lib/helper-client.sh" "$WORK/plain/sub")"
exactly "and what the activation's CC_SANDBOX_PROJECT names, wherever the call runs" "$PROJ" "$(CC_SANDBOX_PROJECT="$WORK/proj" bash -c '. "$1"; helper_project "$2"' _ "$ROOT/lib/helper-client.sh" "$WORK/plain/sub")"
(cd "$WORK/proj/sub" && env -u CC_SANDBOX_PROJECT CC_SANDBOX_SOCKET="$WORK/$GROUP/daemon.sock" env -u CLAUDE_PROJECT_DIR -u __CLAUDE_CC_COMMAND_TEXT "$PREFIX" "eval 'true' < /dev/null $TAIL" > /dev/null 2>&1)
check "a call names its project to the helper" "\"project\":\"$PROJ\"" "$(last_request)"
exactly "an unset CLAUDE_CONFIG_DIR is ~/.claude" "$HOME/.claude" "$(env -u CLAUDE_CONFIG_DIR bash -c '. "$1"; helper_config_dir' _ "$ROOT/lib/helper-client.sh")"

# shellcheck disable=SC2016  # the shell the helper's reply starts expands it, as in Claude Code's own call
check "carried command text reaches the helper, even with CLAUDE_PROJECT_DIR set" "carried" \
    "$(CC_SANDBOX_SOCKET="$WORK/main/daemon.sock" CLAUDE_PROJECT_DIR="$WORK" __CLAUDE_CC_COMMAND_TEXT='echo carried' \
        "$PREFIX" 'eval "$__CLAUDE_CC_COMMAND_TEXT" && pwd -P >| /dev/null' 2>&1)"
check "as the request's commandText" '"commandText":"echo carried"' "$(last_request)"

before=$(asked)
check "a string ending in Claude Code's tail goes to the helper, even with CLAUDE_PROJECT_DIR set" "tail" "$(hook "echo tail $TAIL")"
exactly "so the helper was asked" "$((before + 1))" "$(asked)"

before=$(asked)
check "a string of unknown shape without CLAUDE_PROJECT_DIR goes to the helper" "unknown" "$(bash_call 'echo unknown')"
exactly "so the helper was asked about it" "$((before + 1))" "$(asked)"

before=$(asked)
check "a hook runs without the helper" "hook ran" "$(hook 'echo hook ran')"
check "the tail must end the string" "hook ran" "$(hook "echo hook ran # pwd -P >| x and more")"
exactly "so the helper was not asked about either" "$before" "$(asked)"

# shellcheck disable=SC2016  # $SHELL is expanded by the shell the prefix starts
{
    exactly "a Bash-tool call gets the bash PATH finds for SHELL=bash, since OpenSSH execs \$SHELL for a ProxyCommand" \
        "$(command -v bash)" "$(SHELL=bash bash_call "eval 'printf %s \"\$SHELL\"' < /dev/null $TAIL")"
    exactly "and keeps a SHELL that is already absolute" "/bin/sh" "$(SHELL=/bin/sh bash_call "eval 'printf %s \"\$SHELL\"' < /dev/null $TAIL")"
    exactly "and one PATH does not find" "no-such-shell" "$(SHELL=no-such-shell bash_call "eval 'printf %s \"\$SHELL\"' < /dev/null $TAIL")"
    exactly "a hook keeps SHELL as it is" "bash" "$(SHELL=bash hook 'printf %s "$SHELL"')"
}

# shellcheck disable=SC2016  # $0 is expanded by the shell the prefix starts
check "a hook runs with bash when CLAUDE_CODE_SHELL is unset" "bash" \
    "$(env -u CLAUDE_CODE_SHELL CLAUDE_PROJECT_DIR="$WORK" "$PREFIX" 'echo "$0"' 2>&1)"

bash_call "$(printf 'eval %s < /dev/null %s' "$'echo one\necho line two'" "$TAIL")" > /dev/null
check "a multi-line call reaches the helper whole" 'line two' "$(last_request)"

GROUP=parallel
for i in 1 2 3 4 5 6 7 8; do bash_call "eval 'echo p$i' < /dev/null $TAIL" > "$WORK/out-$i" & done
wait
check "calls that start at once all run" "p1 p2 p3 p4 p5 p6 p7 p8" "$(cat "$WORK"/out-* | sort | tr '\n' ' ')"
exactly "and start one helper between them" "1" "$(jq -r 'select(.command | test("echo p[0-9]")) | .pid' "$FAKE_HELPER_LOG" | sort -u | wc -l | tr -d ' ')"

GROUP=restart
touch "$WORK/restart-once"
check "a call the helper answers with restart runs on a new helper" "after restart" \
    "$(FAKE_HELPER_RESTART_ONCE="$WORK/restart-once" bash_call "eval 'echo after restart' < /dev/null $TAIL")"
exactly "so two helpers were asked" "2" "$(jq -r 'select(.command | test("after restart")) | .pid' "$FAKE_HELPER_LOG" | sort -u | wc -l | tr -d ' ')"

GROUP=refused
out=$(FAKE_HELPER_REPLY=refused bash_call "eval 'touch $WORK/ran' < /dev/null $TAIL"; echo "exit $?")
check "a refused call reports why" "claude-code-sandbox: the fake helper refuses, so the command did not run" "$out"
check "and exits 126" "exit 126" "$out"
check "and runs nothing" "absent" "$([[ -e $WORK/ran ]] && echo present || echo absent)"

GROUP=broken
out=$(CC_SANDBOX_DAEMON="$WORK/no-such-helper.ts" bash_call "eval 'touch $WORK/ran' < /dev/null $TAIL"; echo "exit $?")
check "a helper that does not start leaves the call refused" "did not start" "$out"
check "with exit 126" "exit 126" "$out"
check "and nothing run" "absent" "$([[ -e $WORK/ran ]] && echo present || echo absent)"

mkdir -p "$WORK/real-folder"
ln -s "$WORK/real-folder" "$WORK/linked"
out=$(CC_SANDBOX_SOCKET="$WORK/linked/daemon.sock" env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval 'touch $WORK/ran' < /dev/null $TAIL" 2>&1; echo "exit $?")
check "a socket folder that is a link is refused" "is not a folder of the user's own" "$out"
check "and runs nothing either" "absent" "$([[ -e $WORK/ran ]] && echo present || echo absent)"

out=$(CC_SANDBOX_SOCKET="relative/daemon.sock" env -u CLAUDE_PROJECT_DIR "$PREFIX" "eval 'touch $WORK/ran' < /dev/null $TAIL" 2>&1; echo "exit $?")
check "a socket path that is not absolute is refused" "must be an absolute path" "$out"
check "and runs nothing as well" "absent" "$([[ -e $WORK/ran ]] && echo present || echo absent)"

GROUP=main
check "a call does not need TMPDIR, where a sandboxed process could rewrite its reply" "no tmpdir" \
    "$(TMPDIR="$WORK/no-such-folder" bash_call "eval 'echo no tmpdir' < /dev/null $TAIL")"
exactly "and leaves no reply file behind" "0" "$(find "$WORK/main" -name 'reply.*' | wc -l | tr -d ' ')"

check "a prefix reached through a link finds its helper" "via link" \
    "$(CC_SANDBOX_SOCKET="$WORK/main/daemon.sock" env -u CLAUDE_PROJECT_DIR "$WORK/elsewhere/claude-sandbox-prefix" "eval 'echo via link' < /dev/null $TAIL" 2>&1)"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

#!/usr/bin/env bash

# Suite for hooks/session-context.sh: it must print a SessionStart hook result, and what it tells
# the model must match what the helper closes and opens.
#
#     bash test/session-context.test.sh
#
# The hook reads managed and user settings of the suite's own, for a project of the suite's own, so
# that what it says about them can be checked against them.

set -u
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CLAUDE_CONFIG_DIR CC_SANDBOX_PROJECT CC_SANDBOX_CLAUDE_JSON

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0

# check <name> <command…> — the case passes when the command succeeds.
check() {
    local name=$1
    shift
    if "$@"; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n' "$name"
    fi
}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
ENV_FILE="$WORK/env"
# The managed settings are the example configuration, opening only ~/Code and a folder of the suite's
# own for writing, so that a configuration folder beside that folder counts as one commands cannot
# write, wherever TMPDIR is. The user's settings add to it.
mkdir -p "$WORK/managed" "$WORK/proj" && git init -q "$WORK/proj"
jq --arg writable "$WORK/writable" --arg seatbelt "$ROOT/examples/seatbelt" \
    '.sandbox.filesystem.allowWrite = ["~/Code", $writable] | .sandbox.filesystem.denyRead = ["/Users", "/Volumes"] | .sandbox.seatbelt.profiles |= map(sub("^\\./seatbelt"; $seatbelt))' \
    "$ROOT/examples/macos-developer.json" > "$WORK/managed/managed-settings.json"
printf '{"sandbox": {"filesystem": {"allowWrite": ["~/work"]}}}\n' > "$WORK/user-settings.json"
# Claude Code's record trusts the suite's project, which the sandbox then opens.
PROJ_REAL=$(cd "$WORK/proj" && pwd -P)
jq -n --arg p "$PROJ_REAL" '{projects: {($p): {hasTrustDialogAccepted: true}}}' > "$WORK/trusting.json"
export CC_SANDBOX_CLAUDE_JSON="$WORK/trusting.json"
export CC_SANDBOX_MANAGED_DIR="$WORK/managed" CC_SANDBOX_USER_SETTINGS="$WORK/user-settings.json"
PROJ=$(cd "$WORK/proj" && pwd -P)
SHORT_PROJ=${PROJ/#$HOME/\~}
# hook <env file> [copy] — the session hook of the checkout or a copy, run in the suite's project.
hook() { (cd "$PROJ" && CLAUDE_ENV_FILE="$1" bash "${2:-$ROOT}/hooks/session-context.sh"); }
OUT=$(hook "$ENV_FILE")
CONTEXT=$(jq -r '.hookSpecificOutput.additionalContext // empty' <<<"$OUT" 2>/dev/null)
WRITE_LINE=$(grep -F 'Writing is open' <<<"$CONTEXT")
CLOSED_LINE=${WRITE_LINE##*"What the configuration closes"}

has() { [[ $1 == *"$2"* ]]; }
lacks() { [[ $1 != *"$2"* ]]; }

check "it prints JSON" jq -e . <<<"$OUT" >/dev/null
check "it is a SessionStart result" test "$(jq -r '.hookSpecificOutput.hookEventName' <<<"$OUT")" = SessionStart
check "it says Claude Code's sandbox is off" has "$CONTEXT" "Claude Code's own sandbox is off"
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it names the way out of the sandbox, the Bash tool's flag" has "$CONTEXT" '`dangerouslyDisableSandbox` parameter set to true'
check "it says the flag takes the whole call out" has "$CONTEXT" "the whole call then runs outside the sandbox"
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it has Claude suggest ! nosandbox for what the developer runs themselves" has "$CONTEXT" 'suggest `! nosandbox <command>`'
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "and tells Claude never to start its own calls with it" has "$CONTEXT" 'Never start a Bash call of your own with `nosandbox`'
ELSEWHERE=${CONTEXT//'! nosandbox'/}
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
ELSEWHERE=${ELSEWHERE//'with `nosandbox`'/}
check "it names nosandbox nowhere else, as a way out for Claude's own calls" lacks "$ELSEWHERE" "nosandbox"
check "it no longer says the flag does nothing" lacks "$CONTEXT" "does nothing"
check "it says the developer's own commands run in the sandbox too" has "$CONTEXT" "The developer's own \`!\` commands run in the sandbox too."
check "it says to try a command in the sandbox first, whatever a tool's guide says" has "$CONTEXT" "Try a command in the sandbox first, also when a skill or a tool's own guide says to run it outside one"
check "it names no folder of Claude Code's as writable that the configuration does not open" lacks "$WRITE_LINE" '/jobs'
check "and TMPDIR, which sandbox-runtime opens" has "$WRITE_LINE" "and in \$TMPDIR, wherever"
# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "and in what allowWrite opens, the user's settings first, the lowest layer" has "$WRITE_LINE" "Writing is open in $PROJ_REAL, ~/work, ~/Code, $WORK/writable,"
check "it says reading is closed where denyRead closes it" has "$CONTEXT" 'Reading is closed under /Users, /Volumes,'
check "it no longer says the folder a command runs in is writable" lacks "$WRITE_LINE" "the checkout the command runs in"

check "it says the project's settings files stay closed" has "$CLOSED_LINE" "so do the project's .claude/settings.json and .claude/settings.local.json"
check "and what sandbox-runtime keeps closed below a command's folder unless a profile opens it" has "$CLOSED_LINE" ".git/hooks, .git/config, .gitmodules, .claude/commands and agents, .mcp.json, .idea, .vscode and the shell startup files closed unless the configuration's Seatbelt profiles open them"
SHORT_ROOT=${ROOT/#"$HOME"/\~}
check "and the Seatbelt profiles in effect, in order" has "$CLOSED_LINE" "Seatbelt profiles in effect: $SHORT_ROOT/examples/seatbelt/sysv-semaphores.sb, $SHORT_ROOT/examples/seatbelt/sysctl-read.sb,"
check "and that they are closed to writes" has "$CLOSED_LINE" "and the Seatbelt profiles the configuration names"
NETWORK_LINE=$(grep -F 'Network goes through' <<<"$CONTEXT")
check "it says names resolve in the sandbox" has "$NETWORK_LINE" "Names resolve"
check "it says lookups do not go through the proxy" has "$NETWORK_LINE" "through macOS' resolver rather than the proxy"
check "it says a direct connection reaches only localhost" has "$NETWORK_LINE" "a direct connection reaches only localhost"

# code cannot reach a running VS Code from the sandbox and exits 0 having opened nothing, so the
# hook names the Launch Services call that does, which allowAppleEvents opens.
IDE_LINE=$(grep -F 'To open a folder in an app' <<<"$CONTEXT")
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says to open a folder with open -b" has "$IDE_LINE" '`open -b com.microsoft.VSCode <path>`'
check "it says code opens nothing from the sandbox, though it exits 0" has "$IDE_LINE" "it exits 0 and opens nothing"
jq '.sandbox.allowAppleEvents = false' "$WORK/managed/managed-settings.json" > "$WORK/no-events.json"
mkdir -p "$WORK/no-events" && mv "$WORK/no-events.json" "$WORK/no-events/managed-settings.json"
check "and leaves it out where Apple Events are closed, as open then fails" lacks "$(CC_SANDBOX_MANAGED_DIR="$WORK/no-events" hook "$WORK/no-events-env")" "open -b"

# A call cannot remove the folder it starts in, and the sandbox is set before the command's own cd,
# so a worktree is removed only after a call of its own has left it.
WORKTREE_LINE=$(grep -F 'To remove a worktree' <<<"$CONTEXT")
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says to cd out of a worktree in a call of its own before removing it" has "$WORKTREE_LINE" '`cd` out of it in a call of its own first'
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says a cd in the same command does not help" has "$WORKTREE_LINE" 'a `cd` at the start of the same command does not help'

# Where the configuration comes from, so that a question about it is answered from it.
check "it names the files the configuration comes from, for the session's project" has "$CONTEXT" "The sandbox's configuration for $SHORT_PROJ comes from $WORK/user-settings.json, $WORK/managed/managed-settings.json, merged"
check "and that only the developer can change them" has "$CONTEXT" "Only the developer can change them"

# Under another Claude Code configuration folder, the developer's settings are that folder's. The folder lies outside what the suite's policy lets commands write.
mkdir -p "$WORK/config"
printf '{"sandbox": {"filesystem": {"allowWrite": ["~/from-config"]}}}\n' > "$WORK/config/settings.json"
IN_CONFIG=$( (unset CC_SANDBOX_USER_SETTINGS; CLAUDE_CONFIG_DIR="$WORK/config/" hook "$WORK/config-env") | jq -r .hookSpecificOutput.additionalContext)
check "under CLAUDE_CONFIG_DIR, it names that folder's settings among the files it comes from" has "$IN_CONFIG" "comes from $WORK/config/settings.json,"
# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "and lists what they add" has "$IN_CONFIG" "~/from-config,"
check "and says nothing of ~/.claude, which is the configuration's" lacks "$IN_CONFIG" "belongs to another account"
# A configuration folder where commands may write is one whose settings a command could have written.
mkdir -p "$WORK/writable/config"
IN_WRITABLE=$( (unset CC_SANDBOX_USER_SETTINGS; CLAUDE_CONFIG_DIR="$WORK/writable/config" hook "$WORK/writable-env") | jq -r .hookSpecificOutput.additionalContext)
check "under a configuration folder where commands may write, it says the sandbox refuses commands, and why" has "$IN_WRITABLE" "refuses every Bash command and Claude's file tools in this session, since its configuration for $SHORT_PROJ cannot be used: the Claude Code configuration folder $WORK/writable/config lies where sandboxed commands may write"
check "and its settings add nothing to the text" has "$IN_WRITABLE" "Writing is open in the paths the configuration's allowWrite lists,"
check "nor is it described as where the configuration comes from" lacks "$IN_WRITABLE" "comes from"

# Settings that cannot be read leave the text naming the lists rather than their entries, and saying
# why the sandbox refuses.
mkdir -p "$WORK/broken" && printf 'not json\n' > "$WORK/broken/managed-settings.json"
BROKEN=$(CC_SANDBOX_MANAGED_DIR="$WORK/broken" hook "$WORK/broken-env" | jq -r .hookSpecificOutput.additionalContext)
check "with settings it cannot read, it names the write list" has "$BROKEN" "Writing is open in the paths the configuration's allowWrite lists,"
check "and the read list" has "$BROKEN" "Reading is closed under the folders the configuration's denyRead lists,"
check "and says the sandbox refuses commands, and why" has "$BROKEN" "$WORK/broken/managed-settings.json is not valid JSON"
# A configuration that closes no reads is one the sandbox refuses, and the hook says so.
mkdir -p "$WORK/unconfigured"
UNCONFIGURED=$(CC_SANDBOX_MANAGED_DIR="$WORK/unconfigured" hook "$WORK/unconfigured-env" | jq -r .hookSpecificOutput.additionalContext)
check "the refusal leads the text" has "$(head -n 1 <<<"$BROKEN")" "The sandbox refuses every Bash command"
# A configuration that closes no reads runs, and the hook warns of it, to the model and the developer.
UNCONFIGURED_OUT=$(CC_SANDBOX_MANAGED_DIR="$WORK/unconfigured" hook "$WORK/unconfigured-env")
UNCONFIGURED=$(jq -r .hookSpecificOutput.additionalContext <<<"$UNCONFIGURED_OUT")
check "with no layer closing reads, it does not say the sandbox refuses" lacks "$UNCONFIGURED" "refuses every Bash command"
check "it says reading is open" has "$UNCONFIGURED" "Reading is open wherever this account can read"
check "and warns the model" has "$UNCONFIGURED" "- the configuration has no denyRead, so sandboxed commands can read every file this account can read"
check "and the developer" has "$(jq -r .systemMessage <<<"$UNCONFIGURED_OUT")" "claude-code-sandbox: The configuration has no denyRead"
check "a configuration that closes reads warns of nothing" lacks "$OUT" "systemMessage"
# A project whose own settings configure the sandbox, which Claude Code does not trust yet: they do
# not count, and the developer is told to give the trust.
mkdir -p "$WORK/proj/.claude"
printf '{"sandbox": {"filesystem": {"denyRead": ["/Users"]}}}\n' > "$WORK/proj/.claude/settings.json"
UNTRUSTED=$(CC_SANDBOX_MANAGED_DIR="$WORK/unconfigured" CC_SANDBOX_CLAUDE_JSON="$WORK/no-claude.json" hook "$WORK/untrusted-env" | jq -r .hookSpecificOutput.additionalContext)
check "with an untrusted project whose settings configure it, it warns that they do not count" has "$UNTRUSTED" "Claude Code does not trust $(cd "$WORK/proj" && pwd -P) yet, so the sandbox does not open its folder or count $(cd "$WORK/proj" && pwd -P)/.claude/settings.json"
check "and to accept the trust dialog" has "$UNTRUSTED" "open the project in an interactive Claude Code session once and accept the trust dialog"
check "and that reading is open meanwhile" has "$UNTRUSTED" "the configuration has no denyRead"
jq -n --arg p "$(cd "$WORK/proj" && pwd -P)" '{projects: {($p): {hasTrustDialogAccepted: true}}}' > "$WORK/claude.json"
TRUSTED=$(CC_SANDBOX_MANAGED_DIR="$WORK/unconfigured" CC_SANDBOX_CLAUDE_JSON="$WORK/claude.json" hook "$WORK/trusted-env" | jq -r .hookSpecificOutput.additionalContext)
check "once trusted, the project's settings configure it" has "$TRUSTED" "comes from $WORK/user-settings.json, $SHORT_PROJ/.claude/settings.json, merged"
rm -r "$WORK/proj/.claude"

# A newer release is told to the developer alone, from what the last check recorded, and a record a day
# old is looked up again in a process the session does not wait for. A checkout looks nothing up.
check "a checkout says nothing of releases" lacks "$OUT" "is available"
record() { jq -n --arg v "$1" --argjson t "$2" '{checked: $t, version: $v}' > "$WORK/newest.json"; }
now=$(($(date +%s) * 1000))
record 999.0.0 "$now"
NEWER=$(CC_SANDBOX_UPDATE_FILE="$WORK/newest.json" hook "$WORK/newer-env")
# shellcheck disable=SC2016  # the backticks are the text's own
check "a newer release is told to the developer, with the command" has "$(jq -r .systemMessage <<<"$NEWER")" 'claude-code-sandbox 999.0.0 is available, and '
check "and not to the model" lacks "$(jq -r .hookSpecificOutput.additionalContext <<<"$NEWER")" "is available"
check "unless the developer turned the check off" lacks "$(CC_SANDBOX_NO_UPDATE_CHECK=1 CC_SANDBOX_UPDATE_FILE="$WORK/newest.json" hook "$WORK/newer-env")" "is available"
record 0.0.1 "$now"
check "a release that is not newer is not told" lacks "$(CC_SANDBOX_UPDATE_FILE="$WORK/newest.json" hook "$WORK/newer-env")" "is available"
cat > "$WORK/curl" <<EOF
#!/bin/sh
echo x >> "$WORK/curl-calls"
echo '{"tag_name": "v998.0.0"}'
EOF
chmod +x "$WORK/curl"
check "a fresh record is not looked up again" test ! -e "$WORK/curl-calls"
record 0.0.1 0
CC_SANDBOX_UPDATE_FILE="$WORK/newest.json" CC_SANDBOX_INSTALL_CURL="$WORK/curl" hook "$WORK/newer-env" > /dev/null
for _ in $(seq 50); do [[ $(jq -r .version "$WORK/newest.json" 2> /dev/null) == 998.0.0 ]] && break; sleep 0.1; done
check "an old one is, for the next session" has "$(cat "$WORK/newest.json")" "998.0.0"

# The hook puts the sandbox's bin folder on PATH for the developer's `! nosandbox`.
# shellcheck disable=SC2016  # expanded by the inner bash, which gets the file as its argument
check "it puts its bin folder on PATH, where nosandbox is found" test \
    "$(env -i "$BASH" --norc --noprofile -c '. "$1"; command -v nosandbox' _ "$ENV_FILE")" = "$(cd "$ROOT/bin" && pwd)/nosandbox"

# The flag does not need nosandbox, so only the advice for the developer's own commands depends on
# the PATH: where nosandbox is not on it, the developer is sent to a terminal instead.
SHARED=${CONTEXT%%$'\n\nThe developer\'s own `!` commands'*}
HANDOFF="The developer's own \`!\` commands run in the sandbox too, and this session's start could not give them a way out of it. When the developer has to run something outside the sandbox themselves, such as an interactive login, ask them to run it in a terminal of their own."
check "the advice for the developer's own commands follows the rest" test "$SHARED" != "$CONTEXT"
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "and the flag's advice is in the rest" has "$SHARED" '`dangerouslyDisableSandbox` parameter set to true'
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "and so is the rule for Claude's own calls, whatever the PATH" has "$SHARED" 'Never start a Bash call of your own with `nosandbox`'
check "and so is where the configuration comes from" has "$SHARED" "comes from"
NO_PATH=$(hook /nonexistent/env | jq -r .hookSpecificOutput.additionalContext)
check "where the PATH cannot be set, the context is the rest and the handoff" test "$NO_PATH" = "$SHARED"$'\n\n'"$HANDOFF"

# Under /tmp, as a colon in TMPDIR would keep the folder off PATH for that reason instead.
COPY=$(mktemp -d /tmp/session-context.XXXXXX) || { echo "FAIL could not create a folder for the copies"; exit 1; }
if [[ $COPY != *:* ]] && cp -R "$ROOT/hooks" "$ROOT/bin" "$ROOT/lib" "$ROOT/package.json" "$COPY/" && chmod -x "$COPY/bin/nosandbox" &&
    [[ -f $COPY/bin/nosandbox && ! -x $COPY/bin/nosandbox ]]; then
    NOT_RUNNABLE=$(hook "$COPY/env" "$COPY" | jq -r .hookSpecificOutput.additionalContext)
    check "where nosandbox cannot run, the context is the rest and the handoff" test "$NOT_RUNNABLE" = "$SHARED"$'\n\n'"$HANDOFF"
    check "and it does not put its folder on PATH" test ! -s "$COPY/env"
else
    check "the copy with a nosandbox that cannot run is set up" false
fi

# A colon in the folder would split it into two PATH entries.
COLON="$COPY/sandbox:copy"
if mkdir "$COLON" && cp -R "$ROOT/hooks" "$ROOT/bin" "$ROOT/lib" "$ROOT/package.json" "$COLON/" && [[ -x $COLON/bin/nosandbox ]]; then
    IN_COLON=$(hook "$COPY/colon-env" "$COLON" | jq -r .hookSpecificOutput.additionalContext)
    check "installed under a folder with a colon, the context is the rest and the handoff" test "$IN_COLON" = "$SHARED"$'\n\n'"$HANDOFF"
    check "and it does not put its folder on PATH" test ! -s "$COPY/colon-env"
else
    check "the copy under a folder with a colon is set up" false
fi
rm -rf "$COPY"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

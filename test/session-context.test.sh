#!/usr/bin/env bash

# Suite for hooks/session-context.sh: it must print a SessionStart hook result, and what it tells
# the model must match what the helper closes and opens.
#
#     bash test/session-context.test.sh
#
# The hook reads a policy and developer settings of the suite's own, so that what it says about
# them can be checked against them.

set -u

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
jq '.sandbox.filesystem.allowWrite = ["/tmp", "~/Code"] | .sandbox.filesystem.denyRead = ["/Users", "/Volumes"]' \
    "$ROOT/policy/settings.json" > "$WORK/policy.json"
printf '{"sandbox": {"filesystem": {"allowWrite": ["~/work"]}}}\n' > "$WORK/user-settings.json"
export CC_SANDBOX_POLICY="$WORK/policy.json" CC_SANDBOX_USER_SETTINGS="$WORK/user-settings.json"
OUT=$(CLAUDE_ENV_FILE="$ENV_FILE" bash "$ROOT/hooks/session-context.sh")
CONTEXT=$(jq -r '.hookSpecificOutput.additionalContext // empty' <<<"$OUT" 2>/dev/null)
WRITE_LINE=$(grep -F 'Writing is open' <<<"$CONTEXT")
CLOSED_LINE=${WRITE_LINE##*"What the sandbox's policy closes"}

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
# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "it says writing is open in ~/.claude/jobs" has "$WRITE_LINE" '~/.claude/jobs'
# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "and in what the policy's allowWrite opens, then what the developer's settings add" has "$WRITE_LINE" 'Writing is open in /tmp, ~/Code, ~/work,'
check "it says reading is closed where the policy's denyRead closes it" has "$CONTEXT" 'Reading is closed under /Users, /Volumes,'
check "it no longer says the folder a command runs in is writable" lacks "$WRITE_LINE" "the checkout the command runs in"

# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "it names a file the policy closes" has "$CLOSED_LINE" "~/.gitconfig"
check "it says all of .claude, .mcp.json and .git/hooks can be written" has "$WRITE_LINE" "all of .claude, .mcp.json and .git/hooks included"
NETWORK_LINE=$(grep -F 'Network goes through' <<<"$CONTEXT")
check "it says names resolve in the sandbox" has "$NETWORK_LINE" "Names resolve"
check "it says lookups do not go through the proxy" has "$NETWORK_LINE" "through macOS' resolver rather than the proxy"
check "it says a direct connection reaches only localhost" has "$NETWORK_LINE" "a direct connection reaches only localhost"

for opened in .git/config .idea .vscode .claude/skills .claude/hooks .claude/settings.json .claude/settings.local.json .mcp.json; do
    check "it does not name $opened as closed" lacks "$CLOSED_LINE" "$opened"
done

# code cannot reach a running VS Code from the sandbox and exits 0 having opened nothing, so the
# hook names the Launch Services call that does.
IDE_LINE=$(grep -F 'To open a folder in an app' <<<"$CONTEXT")
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says to open a folder with open -b" has "$IDE_LINE" '`open -b com.microsoft.VSCode <path>`'
check "it says code opens nothing from the sandbox, though it exits 0" has "$IDE_LINE" "it exits 0 and opens nothing"

# A call cannot remove the folder it starts in, and the sandbox is set before the command's own cd,
# so a worktree is removed only after a call of its own has left it.
WORKTREE_LINE=$(grep -F 'To remove a worktree' <<<"$CONTEXT")
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says to cd out of a worktree in a call of its own before removing it" has "$WORKTREE_LINE" '`cd` out of it in a call of its own first'
# shellcheck disable=SC2016  # the backticks are the markdown the model reads, not a substitution
check "it says a cd in the same command does not help" has "$WORKTREE_LINE" 'a `cd` at the start of the same command does not help'

# Where the policy is, so that a question about it is answered from it.
check "it names the policy the helper reads" has "$CONTEXT" "The sandbox's policy is $WORK/policy.json"
# shellcheck disable=SC2088  # the text the model reads, not a path to expand
check "and where the developer's own additions go" has "$CONTEXT" "the developer's own additions in ~/.claude/settings.json"

# A policy that cannot be read leaves the text naming the lists rather than their entries.
printf 'not json\n' > "$WORK/broken.json"
BROKEN=$(CC_SANDBOX_POLICY="$WORK/broken.json" CLAUDE_ENV_FILE="$WORK/broken-env" bash "$ROOT/hooks/session-context.sh" | jq -r .hookSpecificOutput.additionalContext)
check "with a policy it cannot read, it names the policy's write list" has "$BROKEN" "Writing is open in the paths the policy's allowWrite lists,"
check "and its read list" has "$BROKEN" "Reading is closed under the folders the policy's denyRead lists,"
check "and does not say where a policy is" lacks "$BROKEN" "The sandbox's policy is"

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
check "and so is where the policy is" has "$SHARED" "The sandbox's policy is"
NO_PATH=$(CLAUDE_ENV_FILE=/nonexistent/env bash "$ROOT/hooks/session-context.sh" | jq -r .hookSpecificOutput.additionalContext)
check "where the PATH cannot be set, the context is the rest and the handoff" test "$NO_PATH" = "$SHARED"$'\n\n'"$HANDOFF"

# Under /tmp, as a colon in TMPDIR would keep the folder off PATH for that reason instead.
COPY=$(mktemp -d /tmp/session-context.XXXXXX) || { echo "FAIL could not create a folder for the copies"; exit 1; }
if [[ $COPY != *:* ]] && cp -R "$ROOT/hooks" "$ROOT/bin" "$ROOT/lib" "$ROOT/package.json" "$COPY/" && chmod -x "$COPY/bin/nosandbox" &&
    [[ -f $COPY/bin/nosandbox && ! -x $COPY/bin/nosandbox ]]; then
    NOT_RUNNABLE=$(CLAUDE_ENV_FILE="$COPY/env" bash "$COPY/hooks/session-context.sh" | jq -r .hookSpecificOutput.additionalContext)
    check "where nosandbox cannot run, the context is the rest and the handoff" test "$NOT_RUNNABLE" = "$SHARED"$'\n\n'"$HANDOFF"
    check "and it does not put its folder on PATH" test ! -s "$COPY/env"
else
    check "the copy with a nosandbox that cannot run is set up" false
fi

# A colon in the folder would split it into two PATH entries.
COLON="$COPY/sandbox:copy"
if mkdir "$COLON" && cp -R "$ROOT/hooks" "$ROOT/bin" "$ROOT/lib" "$ROOT/package.json" "$COLON/" && [[ -x $COLON/bin/nosandbox ]]; then
    IN_COLON=$(CLAUDE_ENV_FILE="$COPY/colon-env" bash "$COLON/hooks/session-context.sh" | jq -r .hookSpecificOutput.additionalContext)
    check "installed under a folder with a colon, the context is the rest and the handoff" test "$IN_COLON" = "$SHARED"$'\n\n'"$HANDOFF"
    check "and it does not put its folder on PATH" test ! -s "$COPY/colon-env"
else
    check "the copy under a folder with a colon is set up" false
fi
rm -rf "$COPY"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

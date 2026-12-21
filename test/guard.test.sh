#!/usr/bin/env bash

# Suite for claude-sandbox-guard, without a sandbox:
#
#     bash test/guard.test.sh
#
# The guard is copied next to the prefix into a layout whose lib/daemon.ts is test/fake-daemon.ts,
# as in prefix.test.sh, and given hook input as Claude Code gives it. Each group of cases gets a
# socket of its own, because a helper keeps the environment of the call that started it.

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
cp "$ROOT/bin/claude-sandbox-prefix" "$ROOT/bin/claude-sandbox-guard" "$WORK/copy/bin/"
cp "$ROOT/test/fake-daemon.ts" "$WORK/copy/lib/daemon.ts"
cp "$ROOT/lib/daemon-process.ts" "$ROOT/lib/helper-client.sh" "$WORK/copy/lib/"
printf '{"type":"module"}\n' > "$WORK/copy/package.json"
GUARD="$WORK/copy/bin/claude-sandbox-guard"
PREFIX="$WORK/copy/bin/claude-sandbox-prefix"
ln -s "$PREFIX" "$WORK/elsewhere/prefix-link"
printf '#!/bin/sh\nexec "$@"\n' > "$WORK/elsewhere/other-prefix" && chmod +x "$WORK/elsewhere/other-prefix"
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CC_SANDBOX_DAEMON FAKE_HELPER_CHECK CLAUDE_CONFIG_DIR
export FAKE_HELPER_LOG="$WORK/helper.log"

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

INPUT=$(jq -cn --arg cwd "$WORK" '{session_id: "s-1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: "Bash", tool_use_id: "toolu_1", tool_input: {command: "echo hi"}}')

# guard <mode> [input] — runs the guard as Claude Code runs the hook, against socket group $GROUP,
# and prints its stderr and exit code.
GROUP=main
guard() {
    CC_SANDBOX_SOCKET="$WORK/$GROUP/daemon.sock" CLAUDE_CODE_SHELL_PREFIX="${PREFIX_SETTING-$PREFIX}" \
        "$GUARD" "$1" <<<"${2-$INPUT}" 2>&1
    echo "exit $?"
}

check "a call passes when the prefix is set and the helper is healthy" "exit 0" "$(guard pre-tool)"
check "and says nothing" "exit 0" "$(guard pre-tool | head -n 1)"
check "a prompt passes too" "exit 0" "$(guard prompt)"
check "the guard starts the helper when none answers" "/check" "$(jq -r .url "$FAKE_HELPER_LOG" | sort -u)"
check "and tells it the hook's working directory" "\"cwd\":\"$WORK\"" "$(tail -n 1 "$FAKE_HELPER_LOG")"
CLAUDE_CONFIG_DIR="$HOME/.claude-other" guard pre-tool > /dev/null
check "and the session's Claude Code configuration folder, which the helper checks against its own" "\"configDir\":\"$HOME/.claude-other\"" "$(tail -n 1 "$FAKE_HELPER_LOG")"
guard pre-tool > /dev/null
check "a call's check registers it by its session and tool_use_id, with its command, unflagged" \
    '"sessionId":"s-1","toolUseId":"toolu_1","command":"echo hi","unsandboxed":false}' "$(tail -n 1 "$FAKE_HELPER_LOG")"
guard pre-tool "$(jq -c '.tool_input.dangerouslyDisableSandbox = true' <<<"$INPUT")" > /dev/null
check "a call the model sent with dangerouslyDisableSandbox is named as flagged" '"command":"echo hi","unsandboxed":true}' "$(tail -n 1 "$FAKE_HELPER_LOG")"
guard pre-tool "$(jq -c '.tool_input.dangerouslyDisableSandbox = "true"' <<<"$INPUT")" > /dev/null
check "a flag that is not the boolean true is not" '"unsandboxed":false}' "$(tail -n 1 "$FAKE_HELPER_LOG")"
guard pre-tool "$(jq -c '.tool_input.command = "cat <<EOF\nx\nEOF\n"' <<<"$INPUT")" > /dev/null
check "the command keeps the newline it ends in, as the call the prefix gets does" '"command":"cat <<EOF\nx\nEOF\n"' "$(tail -n 1 "$FAKE_HELPER_LOG")"
guard prompt "$(jq -c 'del(.tool_use_id, .tool_input)' <<<"$INPUT")" > /dev/null
exactly "a prompt's check names no call" '{"cwd":"'"$WORK"'","shell":"'"${CLAUDE_CODE_SHELL:-bash}"'"}' "$(tail -n 1 "$FAKE_HELPER_LOG" | jq -c '{cwd, shell, sessionId, toolUseId, command, unsandboxed} | with_entries(select(.value != null))')"
check "a prefix setting that reaches the prefix through a link passes" "exit 0" "$(PREFIX_SETTING="$WORK/elsewhere/prefix-link" guard pre-tool)"

out=$(PREFIX_SETTING='' guard pre-tool)
check "an unset prefix refuses" "CLAUDE_CODE_SHELL_PREFIX is not set" "$out"
check "with exit 2, which blocks the call" "exit 2" "$out"
out=$(PREFIX_SETTING='' guard prompt)
check "a prompt goes through all the same, so that Claude can go on with its other tools" "exit 0" "$out"
check "showing the developer why Bash is refused" '"systemMessage":"The sandbox is not working: CLAUDE_CODE_SHELL_PREFIX is not set' "$out"
check "and telling Claude" '"additionalContext":"The sandbox is not working: CLAUDE_CODE_SHELL_PREFIX is not set' "$out"
check "another prefix refuses" "other-prefix, not " "$(PREFIX_SETTING="$WORK/elsewhere/other-prefix" guard pre-tool)"
check "and so does a prefix that does not exist" "exit 2" "$(PREFIX_SETTING="$WORK/elsewhere/missing" guard pre-tool)"

check "a mode the guard does not know refuses" "not as prompt, pre-tool or post-tool" "$(guard other)"
check "input that is not JSON refuses" "is not JSON" "$(guard pre-tool 'not json')"
check "input without a working directory refuses" "has no working directory" "$(guard pre-tool '{"session_id":"s-1"}')"
check "input without a session id refuses" "no session id" "$(guard pre-tool "$(jq -c 'del(.session_id)' <<<"$INPUT")")"
check "and so does a session id that is not one" "no session id" "$(guard pre-tool "$(jq -c '.session_id = "../x"' <<<"$INPUT")")"

GROUP=unhealthy
out=$(FAKE_HELPER_CHECK=refused guard pre-tool)
check "a helper that refuses the check refuses the call, with its reason" "the fake helper is unhealthy" "$out"
check "with exit 2" "exit 2" "$out"
out=$(guard prompt)
check "and shows the reason on the prompt" "the fake helper is unhealthy" "$out"
check "which goes through" "exit 0" "$out"
check "telling Claude it can go on with its other tools" "Claude can go on with its other tools" "$out"

GROUP=unconfigured
FAKE_HELPER_CHECK=unconfigured guard pre-tool > /dev/null
out=$(guard prompt)
check "a prompt under a configuration that cannot be used says the file tools are refused too" "refuses its Bash commands and Claude's file tools until it is fixed" "$out"
check "and not that Claude can go on with them" "absent" "$([[ $out == *"other tools"* ]] && echo present || echo absent)"

GROUP=broken
out=$(CC_SANDBOX_DAEMON="$WORK/no-such-helper.ts" guard pre-tool)
check "a helper that does not start refuses" "did not start" "$out"
check "with exit 2 as well" "exit 2" "$out"

mkdir -p "$WORK/crash/bin" "$WORK/crash/lib"
cp "$ROOT/bin/claude-sandbox-guard" "$WORK/crash/bin/"
# shellcheck disable=SC2016  # the unexpanded variable is the crash the stub causes when sourced
printf ': "$no_such_variable"\n' > "$WORK/crash/lib/helper-client.sh"
out=$(CLAUDE_CODE_SHELL_PREFIX="$PREFIX" "$WORK/crash/bin/claude-sandbox-guard" pre-tool <<<"$INPUT" 2>&1; echo "exit $?")
check "a guard that crashes refuses the call instead of letting it through" "exit 2" "$out"
check "and says it could not run" "guard could not run" "$out"
out=$(CLAUDE_CODE_SHELL_PREFIX="$PREFIX" "$WORK/crash/bin/claude-sandbox-guard" prompt <<<"$INPUT" 2>&1; echo "exit $?")
check "and lets a prompt through with that reason" '"systemMessage":"The sandbox is not working: the guard could not run (exit 1)' "$out"
# Exit 2 is how bash itself ends on some errors, such as a syntax error, and it blocks a prompt.
printf 'exit 2\n' > "$WORK/crash/lib/helper-client.sh"
out=$(CLAUDE_CODE_SHELL_PREFIX="$PREFIX" "$WORK/crash/bin/claude-sandbox-guard" prompt <<<"$INPUT" 2>&1; echo "exit $?")
check "also when it ends with exit 2" "the guard could not run (exit 2)" "$out"
check "which then does not block the prompt" "exit 0" "$out"

mkdir -p "$WORK/real-folder" && ln -s "$WORK/real-folder" "$WORK/linked"
out=$(CC_SANDBOX_SOCKET="$WORK/linked/daemon.sock" CLAUDE_CODE_SHELL_PREFIX="$PREFIX" "$GUARD" pre-tool <<<"$INPUT" 2>&1; echo "exit $?")
check "a socket folder that is a link refuses" "is not a folder of the user's own" "$out"

GROUP=restart
touch "$WORK/restart-once"
check "a helper that asks to be replaced is replaced, and the check passes" "exit 0" "$(FAKE_HELPER_RESTART_ONCE="$WORK/restart-once" guard pre-tool)"

# call <session> <tool_use_id> [event] [error] — the hook input for one Bash call, or for the tool
# TOOL names, in the background when BACKGROUND is true, in the permission mode MODE names or auto.
# A PostToolUse carries the call's result, RESPONSE unless set, as a PostToolUse hook got it for
# `echo hi` under `claude -p` on Claude Code 2.1.331.
HI='{"stdout":"hi","stderr":"","interrupted":false,"isImage":false,"noOutputExpected":false}'
call() {
    jq -cn --arg cwd "$WORK" --arg s "$1" --arg id "$2" --arg ev "${3-PostToolUse}" --arg err "${4-}" --argjson response "${RESPONSE-$HI}" \
        --arg tool "${TOOL-Bash}" --argjson bg "${BACKGROUND-false}" --arg mode "${MODE-auto}" \
        '{session_id: $s, cwd: $cwd, hook_event_name: $ev, permission_mode: $mode, tool_name: $tool, tool_use_id: $id,
          tool_input: ({command: "echo hi"} + if $bg then {run_in_background: true} else {} end)}
        + if $ev == "PostToolUse" then {tool_response: $response} else {} end + if $err != "" then {error: $err} else {} end'
}
# through_prefix <session> — the call's command reaching the helper through the prefix.
through_prefix() {
    CC_SANDBOX_SOCKET="$WORK/$GROUP/daemon.sock" CLAUDE_CODE_SESSION_ID="$1" env -u CLAUDE_PROJECT_DIR \
        "$PREFIX" "eval 'echo hi' < /dev/null && pwd -P >| $WORK/cwd" > /dev/null 2>&1
}
tripped() { [[ -e $WORK/$GROUP/tripped/$1 ]] && echo tripped || echo clear; }

GROUP=bypass
guard pre-tool "$(call s-ok toolu_ok PreToolUse)" > /dev/null
through_prefix s-ok
check "a call that reached the helper passes its post-call check" "exit 0" "$(guard post-tool "$(call s-ok toolu_ok)")"
check "and leaves the session running" "clear" "$(tripped s-ok)"

# unconfirmed <session> <tool_use_id> [event error] — a call that never reaches the helper, through both hooks.
unconfirmed() {
    guard pre-tool "$(call "$1" "$2" PreToolUse)" > /dev/null
    guard post-tool "$(call "$1" "$2" "${3-PostToolUse}" "${4-}")"
}
# EPOCHREALTIME in microseconds, whichever decimal separator the locale gives it.
start=${EPOCHREALTIME//[.,]/}
out=$(unconfirmed s-by toolu_by1)
took=$(( ${EPOCHREALTIME//[.,]/} - start ))
check "a call that never reached the helper lets the session run on" "exit 0" "$out"
check "without a word to Claude" "exit 0" "$(head -n 1 <<<"$out")"
check "and without waiting for it, since a call in the foreground has run by its post-call hook" "quick" \
    "$( ((took < 2000000)) && echo quick || echo "took $took µs")"
check "so does the second in a row" "exit 0" "$(unconfirmed s-by toolu_by2)"
out=$(unconfirmed s-by toolu_by3)
check "the third in a row stops the session" "may have run outside the sandbox: echo hi" "$out"
check "with exit 2, which Claude sees" "exit 2" "$out"
check "the session is recorded as stopped" "tripped" "$(tripped s-by)"
out=$(guard pre-tool "$(call s-by toolu_2 PreToolUse)")
check "its next call is refused" "did not reach the sandbox helper and may have run outside the sandbox (echo hi" "$out"
check "with the command that lets the developer go on in the session" "! nosandbox rm $WORK/$GROUP/tripped/s-by" "$out"
check "but its next prompt goes through, for Claude's other tools" "exit 0" "$(guard prompt "$(call s-by toolu_3 UserPromptSubmit)")"
check "while another session runs on" "exit 0" "$(guard pre-tool "$(call s-ok toolu_4 PreToolUse)")"
rm "$WORK/$GROUP/tripped/s-by"
check "once the developer removes the record, the session's calls pass again" "exit 0" "$(guard pre-tool "$(call s-by toolu_5 PreToolUse)")"

unconfirmed s-reset toolu_r1 > /dev/null
unconfirmed s-reset toolu_r2 > /dev/null
guard pre-tool "$(call s-reset toolu_r3 PreToolUse)" > /dev/null
through_prefix s-reset
guard post-tool "$(call s-reset toolu_r3)" > /dev/null
unconfirmed s-reset toolu_r4 > /dev/null
check "a call that reached the helper starts the count again" "exit 0" "$(unconfirmed s-reset toolu_r5)"
check "so two more do not stop the session" "clear" "$(tripped s-reset)"

unconfirmed s-race toolu_c1 > /dev/null
unconfirmed s-race toolu_c2 > /dev/null &
unconfirmed s-race toolu_c3 > /dev/null &
wait
check "two misses at once after one still stop the session at the third, parallel post-call hooks losing no count" "tripped" "$(tripped s-race)"

unconfirmed s-fail toolu_f1 PostToolUseFailure 'Exit code 1' > /dev/null
unconfirmed s-fail toolu_f2 PostToolUseFailure $'Exit code 2\nls: cannot access \'/x\': No such file or directory' > /dev/null
check "failed calls that never reached the helper count too, also with the command's stderr after the code" "exit 2" \
    "$(unconfirmed s-fail toolu_f3 PostToolUseFailure 'Exit code 1')"
for n in 1 2 3; do
    unconfirmed s-126 "toolu_r$n" PostToolUseFailure $'Exit code 126\nclaude-code-sandbox: the sandbox helper refused the call, so the command did not run' > /dev/null
    unconfirmed s-nostart "toolu_n$n" PostToolUseFailure 'Interrupted by user' > /dev/null
done
check "the prefix's own refusal, exit 126, and a failure without an exit code, a call that never started, do not count" \
    "clear clear" "$(tripped s-126) $(tripped s-nostart)"

# Under bash 3.2 the guard still refuses, rather than crashing, which would let the call through.
if (($(/bin/bash -c 'echo "${BASH_VERSINFO[0]}"') < 5)); then
    out=$(CLAUDE_CODE_SHELL_PREFIX="$PREFIX" /bin/bash "$GUARD" pre-tool <<<"$INPUT" 2>&1; echo "exit $?")
    check "a bash older than 5 refuses the call with that reason, not as a crash" "The sandbox is not working: the sandbox needs bash 5" "$out"
    check "with exit 2" "exit 2" "$out"
fi

export BACKGROUND=true
guard pre-tool "$(call s-bg toolu_bg PreToolUse)" > /dev/null
guard post-tool "$(call s-bg toolu_bg)" > "$WORK/bg-out" &
sleep 1
through_prefix s-bg
wait
# missed <session> — whether a call of the session is recorded as unconfirmed.
missed() { [[ -e $WORK/$GROUP/unconfirmed/$1 ]] && echo missed || echo none; }
check "a background call whose post-call hook comes before it starts passes once it reaches the helper" "exit 0 none" \
    "$(cat "$WORK/bg-out") $(missed s-bg)"
unset BACKGROUND
export TOOL=Monitor
guard pre-tool "$(call s-mon toolu_mon PreToolUse)" > /dev/null
guard post-tool "$(call s-mon toolu_mon)" > "$WORK/mon-out" &
sleep 1
through_prefix s-mon
wait
check "and so does a Monitor" "exit 0 none" "$(cat "$WORK/mon-out") $(missed s-mon)"
unset TOOL
guard pre-tool "$(call s-fg toolu_fg PreToolUse)" > /dev/null
guard post-tool "$(call s-fg toolu_fg)" > /dev/null &
sleep 1
through_prefix s-fg
wait
check "while a call in the foreground that reaches the helper only after its post-call hook is not waited for" "missed" "$(missed s-fg)"

guard prompt "$(call s-prompt toolu_p UserPromptSubmit)" > /dev/null
check "a prompt registers no call, even with a tool_use_id in its input" "exit 0" "$(guard post-tool "$(call s-prompt toolu_p)")"

GROUP=forget
FAKE_HELPER_FORGET=1 guard pre-tool "$(call s-gone toolu_g PreToolUse)" > /dev/null
check "a call the helper no longer knows, after a restart, passes" "exit 0" "$(guard post-tool "$(call s-gone toolu_g)")"

exactly "the guard leaves no reply file behind" "0" "$(find "$WORK" -name 'reply.*' | wc -l | tr -d ' ')"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

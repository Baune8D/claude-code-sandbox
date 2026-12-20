#!/usr/bin/env bash

# Suite for nosandbox, which only runs its arguments; the helper decides whether that
# happens outside the sandbox. Inside the sandbox it refuses instead, since it got there
# by not being the call's first word.
#
#     bash test/unsandboxed.test.sh

set -u

CMD="$(cd "$(dirname "$0")/.." && pwd)/bin/nosandbox"
PASS=0
FAIL=0

# check <name> <expected> <actual>
check() {
    if [[ $3 == "$2" ]]; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3"
    fi
}

# nosandbox as the helper runs it outside the sandbox, also when this suite runs inside one.
outside() { env -u SANDBOX_RUNTIME "$CMD" "$@"; }
inside() { SANDBOX_RUNTIME=1 "$CMD" "$@"; }

check "without arguments it prints its usage" "usage: nosandbox <command> [args...]" "$(outside 2>&1)"
check "without arguments it exits 2" "2" "$(outside >/dev/null 2>&1; echo $?)"
check "it runs its arguments" "hello" "$(outside echo hello)"
check "it passes the exit code on" "3" "$(outside sh -c 'exit 3'; echo $?)"
check "it keeps an argument with spaces as one" "a b|c" "$(outside printf '%s|%s' 'a b' c)"
# shellcheck disable=SC2016  # the literal $HOME is the point: nothing may expand it
check "it does not run its arguments through a shell" '$HOME; echo x' "$(outside printf '%s' '$HOME; echo x')"
check "a missing command fails with 127" "127" "$(outside cc-sandbox-no-such-command 2>/dev/null; echo $?)"

check "inside the sandbox it does not run its arguments" "" "$(inside echo hello 2>/dev/null)"
check "inside the sandbox it exits 126" "126" "$(inside echo hello >/dev/null 2>&1; echo $?)"
check "inside the sandbox it says why" \
    "nosandbox: this runs in the sandbox, since nosandbox leaves it only as the first word of a command. Start a command of its own with it, and put what came before it in another. A Bash-tool call leaves the sandbox through its dangerouslyDisableSandbox parameter instead." \
    "$(inside echo hello 2>&1)"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

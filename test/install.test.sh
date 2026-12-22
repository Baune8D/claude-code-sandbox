#!/usr/bin/env bash

# Suite for install.sh and what only an installed copy does. It installs this checkout into a
# temporary folder, under a terminal's PATH and /bin/sh, downloads Node the first time, and runs
# commands under Seatbelt, so it must run outside any sandbox:
#
#     bash test/install.test.sh
#
# An installed copy ignores the variables that move its socket, so the suite gives it a home of its
# own and never touches the developer's helper.

set -u
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CLAUDE_CONFIG_DIR

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0
WORK="$(mktemp -d)"
FAKE_HOME="$WORK/home"
DEST="$WORK/opt/sandbox"
REAL_HOME="$HOME"
# The installer links claude-sandbox into ~/.local/bin, which no install of the suite may touch.
REAL_LINK=$(readlink "$REAL_HOME/.local/bin/claude-sandbox" || echo none)
cleanup() {
    for pid in "$FAKE_HOME"/.cache/claude-sandbox/*.sock.pid; do [[ -f $pid ]] && kill "$(cat "$pid")" 2>/dev/null; done
    rm -rf "$WORK"
    rm -f "$REAL_HOME/zz-cc-sandbox-install-probe-$$"
}
trap cleanup EXIT

# The installed copy reads no test variable, so the suite configures it as a user would: the example
# configuration in the user's settings of the suite's home folder.
mkdir -p "$FAKE_HOME/.claude" "$WORK/repo/.claude"
git init -q "$WORK/repo"
cp "$ROOT/examples/macos-developer.json" "$FAKE_HOME/.claude/settings.json" && cp -R "$ROOT/examples/seatbelt" "$FAKE_HOME/.claude/seatbelt"

# check <name> <expected substring> <actual output>
check() {
    if [[ $3 == *"$2"* ]]; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3"
    fi
}

# exactly <name> <expected> <actual>
exactly() {
    if [[ $3 == "$2" ]]; then
        PASS=$((PASS + 1))
    else
        FAIL=$((FAIL + 1))
        printf 'FAIL %s\n  expected: %s\n  got:      %s\n' "$1" "$2" "$3"
    fi
}

# install <source> — runs install.sh as a developer's terminal would, whose PATH finds Apple's bash
# unless TERMINAL_PATH gives another, with a Homebrew of the suite's own that has no bash until a
# test gives it one.
install() {
    env -i HOME="$REAL_HOME" PATH="${TERMINAL_PATH:-/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin}" HOMEBREW_PREFIX="$WORK/brew" \
        CC_SANDBOX_INSTALL_SOURCE="$1" CC_SANDBOX_INSTALL_DIR="$DEST" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh "$ROOT/install.sh" 2>&1
    echo "exit $?"
}

# bash_call <command> — a Bash-tool call through the installed prefix, from the repository.
bash_call() {
    local q
    printf -v q '%q' "$1"
    (cd "$WORK/repo" && env -u CLAUDE_PROJECT_DIR HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox-prefix" "eval $q < /dev/null && pwd -P >| $WORK/cwd" 2>&1)
}
# socket_of <config dir> — the installed prefix's socket for the repository of that configuration
# folder, under the suite's home folder.
REPO_REAL=$(cd "$WORK/repo" && pwd -P)
socket_of() { HOME="$FAKE_HOME" bash -c '. "$1"; helper_socket "$2" "$3"' _ "$ROOT/lib/helper-client.sh" "$1" "$REPO_REAL"; }
SOCKET=$(socket_of "$FAKE_HOME/.claude")
helper_pid() { cat "$SOCKET.pid" 2>/dev/null; }

out=$(install "$ROOT")
check "install.sh installs from a local source under a terminal's PATH" "exit 0" "$out"
check "with its own Node" "v24.22.2" "$("$DEST/node/bin/node" --version)"
check "and sandbox-runtime" "sandbox-runtime" "$(ls "$DEST/node_modules/@anthropic-ai")"
check "with the tunnel fix lib/patch-sandbox-runtime.ts carries" "carries the fix" \
    "$(grep -qF "upstream.on('close', hadError => { if (hadError) socket.destroy(); });" "$DEST/node_modules/@anthropic-ai/sandbox-runtime/dist/sandbox/http-proxy.js" && echo "carries the fix" || echo "lacks it")"
check "and the INSTALLED file" "local " "$(cat "$DEST/INSTALLED")"
check "and links claude-sandbox where it can be run by its name" "$DEST/bin/claude-sandbox" "$(readlink "$WORK/linked-bin/claude-sandbox")"
check "saying the folder is not on PATH" "$WORK/linked-bin, which is not on PATH" "$out"
check "through which it runs, and names its version" "version:           $(jq -r .version "$ROOT/package.json"), in " "$(HOME="$FAKE_HOME" "$WORK/linked-bin/claude-sandbox" status "$WORK/repo" 2>&1)"
check "and none of the notes git ignores" "absent" "$(compgen -G "$DEST/*.local.md" > /dev/null && echo present || echo absent)"
check "and no tests" "absent" "$([[ -e $DEST/test ]] && echo present || echo absent)"
exactly "under Apple's bash, it ends by saying to install bash 5 with Homebrew" \
    "install-sandbox: bash on PATH is /bin/bash 3.2, but the sandbox needs bash 5: install it with 'brew install bash'" \
    "$(tail -n 2 <<<"$out" | head -n 1 | sed 's/3\.2[^,]*,/3.2,/')"

check "a call through the installed prefix runs" "installed ok" "$(bash_call 'echo installed ok')"
check "in the sandbox" "Operation not permitted" "$(bash_call "touch $(printf %q "$REAL_HOME/zz-cc-sandbox-install-probe-$$")")"
check "on a helper run by the installed Node" "$DEST/node/bin/node" "$(ps -o command= -p "$(helper_pid)")"
check "an installed copy ignores the variables that move the socket, the helper and its settings" "still runs" \
    "$(CC_SANDBOX_SOCKET="$WORK/elsewhere.sock" CC_SANDBOX_DAEMON=/nonexistent CC_SANDBOX_MANAGED_DIR="$WORK/nowhere" CC_SANDBOX_USER_SETTINGS=/nonexistent CC_SANDBOX_CLAUDE_JSON=/nonexistent bash_call 'echo still runs')"
check "and creates no socket where they point" "absent" "$([[ -e $WORK/elsewhere.sock ]] && echo present || echo absent)"

# A session under another Claude Code configuration folder, as an account of claude-code-accounts
# runs, reaches a helper of its own, on that folder's socket, with that folder's settings. The suite's
# home folder lies in the per-user temporary folder, and the sandbox takes no settings from a
# configuration folder whose settings open that folder for writing.
mkdir -p "$FAKE_HOME/.claude-other"
check "a configuration folder without settings runs its calls, with what sandbox-runtime does of its own" "home readable" \
    "$(CLAUDE_CONFIG_DIR="$FAKE_HOME/.claude-other" bash_call "ls $(printf %q "$REAL_HOME") >/dev/null 2>&1 && echo home readable || echo home blocked")"
cp "$ROOT/examples/macos-developer.json" "$FAKE_HOME/.claude-other/settings.json" && cp -R "$ROOT/examples/seatbelt" "$FAKE_HOME/.claude-other/seatbelt"
check "one whose settings let commands write it is refused" "lies where sandboxed commands may write" \
    "$(CLAUDE_CONFIG_DIR="$FAKE_HOME/.claude-other" bash_call 'echo other account')"
jq '.sandbox.filesystem.allowWrite -= ["/private/var/folders"]' "$ROOT/examples/macos-developer.json" > "$FAKE_HOME/.claude-other/settings.json"
check "a call under another configuration folder runs" "other account" "$(CLAUDE_CONFIG_DIR="$FAKE_HOME/.claude-other" bash_call 'echo other account')"
other_pid=$(cat "$(socket_of "$FAKE_HOME/.claude-other").pid" 2>/dev/null)
check "on a helper of its own" "own" "$([[ -n $other_pid && $other_pid != "$(helper_pid)" ]] && echo own || echo "shared: $other_pid")"
check "which serves that folder, while the first one still serves ~/.claude" "both running" \
    "$(kill -0 "$other_pid" 2>/dev/null && kill -0 "$(helper_pid)" 2>/dev/null && echo both running)"

# guard <mode> — the installed guard as Claude Code runs it.
guard() {
    jq -cn --arg cwd "$WORK/repo" '{session_id: "s-install", cwd: $cwd, tool_name: "Bash", tool_input: {command: "true"}}' |
        env HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox-guard" "$1" 2>&1
    echo "exit $?"
}
check "the installed guard lets a call through" "exit 0" "$(CLAUDE_CODE_SHELL_PREFIX="$DEST/bin/claude-sandbox-prefix" guard pre-tool)"
check "it refuses without the prefix" "exit 2" "$(env -u CLAUDE_CODE_SHELL_PREFIX bash -c "$(declare -f guard); WORK='$WORK' FAKE_HOME='$FAKE_HOME' DEST='$DEST' guard pre-tool")"

# The suite's folders are all under the per-user temporary folder, which the configuration opens for
# writing, so a refusal there is the protection of the copy and the project's settings.
check "a sandboxed call cannot write into the installed copy, though the configuration opens the folder it is in" "Operation not permitted" \
    "$(bash_call "touch $(printf %q "$DEST/zz-probe")")"
check "nor the project's settings files" "Operation not permitted" "$(bash_call ': >> .claude/settings.json')"
check "while the rest of the home folder the suite gives it can be written" "written" "$(bash_call 'mkdir -p ~/.config/other && echo written')"
# file_check <tool> <path> — the installed file check as Claude Code runs it.
file_check() {
    jq -cn --arg cwd "$WORK/repo" --arg tool "$1" --arg path "$2" '{session_id: "s-install", cwd: $cwd, tool_name: $tool, tool_input: {file_path: $path}}' |
        env HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox-file-check" 2>&1
    echo "exit $?"
}
check "the installed file check keeps Claude's Write out of the copy" "exit 2" "$(file_check Write "$DEST/lib/policy.ts")"
check "and out of the project's settings" "exit 2" "$(file_check Write "$WORK/repo/.claude/settings.local.json")"
check "while it lets a write to the repository through" "exit 0" "$(file_check Write "$WORK/repo/README.md")"

# No configuration ships with the sandbox: without the user's settings it runs with what
# sandbox-runtime does of its own, and their changes count from the next call.
mv "$FAKE_HOME/.claude/settings.json" "$WORK/user-settings.json"
check "without a configuration, the installed copy runs a call" "ran" "$(bash_call 'echo ran')"
check "which writes nothing it is not told to" "Operation not permitted" "$(bash_call 'touch no-settings-probe')"
check "and its file check lets a read through" "exit 0" "$(file_check Read "$WORK/repo/README.md")"
check "and refuses a write, as the sandbox does" "exit 2" "$(file_check Write "$WORK/repo/README.md")"
jq '.sandbox.filesystem.allowWrite -= ["/private/var/folders"]' "$WORK/user-settings.json" > "$FAKE_HOME/.claude/settings.json"
check "the user's settings configure it from the next call: without the temporary folder, the repository there cannot be written" "Operation not permitted" \
    "$(bash_call 'touch own-settings-probe')"
cp "$WORK/user-settings.json" "$FAKE_HOME/.claude/settings.json"
check "and with it, it can" "written" "$(bash_call 'touch own-settings-probe && echo written')"

# claude-sandbox enable writes the activation into the project's settings.local.json, which the
# user's own other settings there survive, and disable takes it out again.
printf '{"permissions": {"allow": ["Bash(make test)"]}, "sandbox": {"excludedCommands": ["make test"]}}\n' > "$WORK/repo/.claude/settings.local.json"
out=$(HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox" enable "$WORK/repo/.claude" 2>&1)
local_settings=$(cat "$WORK/repo/.claude/settings.local.json")
check "claude-sandbox enable switches it on for the folder's project" "Switched the sandbox on for $REPO_REAL" "$out"
exactly "naming the installed prefix, its links resolved" "$(cd "$DEST/bin" && pwd -P)/claude-sandbox-prefix" "$(jq -r .env.CLAUDE_CODE_SHELL_PREFIX <<<"$local_settings")"
exactly "and the project, wherever a call runs" "$REPO_REAL" "$(jq -r .env.CC_SANDBOX_PROJECT <<<"$local_settings")"
exactly "with the guard's hooks" '["prompt"]' "$(jq -c '.hooks.UserPromptSubmit[0].hooks[0].args' <<<"$local_settings")"
exactly "and keeping what the file held" '["Bash(make test)"] ["make test"] false' \
    "$(jq -c '.permissions.allow' <<<"$local_settings") $(jq -c '.sandbox.excludedCommands' <<<"$local_settings") $(jq -c '.sandbox.enabled' <<<"$local_settings")"
HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox" enable "$WORK/repo" > /dev/null
exactly "enabling twice adds nothing twice" "1" "$(jq '.hooks.UserPromptSubmit | length' "$WORK/repo/.claude/settings.local.json")"
status=$(HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox" status "$WORK/repo" 2>&1)
check "claude-sandbox status names where it is switched on" "switched on in:    $REPO_REAL/.claude/settings.local.json" "$status"
check "and that the project's settings do not count until Claude Code trusts it" "trusted:           no" "$status"
check "and what it reads" "denyRead:          /Users, /Volumes" "$status"
HOME="$FAKE_HOME" "$DEST/bin/claude-sandbox" disable "$WORK/repo" > /dev/null
exactly "claude-sandbox disable takes the activation out and leaves the rest" \
    '{"permissions":{"allow":["Bash(make test)"]},"sandbox":{"excludedCommands":["make test"]}}' "$(jq -c . "$WORK/repo/.claude/settings.local.json")"


settings=$(cat "$DEST/claude-settings.json")
check "it writes the Claude Code settings that switch it on, naming the installed prefix" "\"CLAUDE_CODE_SHELL_PREFIX\": \"$DEST/bin/claude-sandbox-prefix\"" "$settings"
missing=$(jq -r '.hooks[][].hooks[].command' <<<"$settings" | while read -r command; do [[ $command == "$DEST"/* && -x $command ]] || echo "$command"; done)
exactly "and every hook it names is a program of the installed copy" "" "$missing"
exactly "with the argument each hook of the guard needs" '["prompt","pre-tool","post-tool","post-tool"]' \
    "$(jq -c '[.hooks.UserPromptSubmit, .hooks.PreToolUse, .hooks.PostToolUse, .hooks.PostToolUseFailure | .[] | .hooks[] | select(.command | endswith("guard")) | .args[0]]' <<<"$settings")"
exactly "the ask rules that keep both ways out of the sandbox behind a prompt" '["Bash(dangerouslyDisableSandbox:true)","Bash(nosandbox *)"]' "$(jq -c .permissions.ask <<<"$settings")"
check "and an Edit deny on the copy, as an absolute path" "\"Edit(/$DEST/**)\"" "$settings"
exactly "with Claude Code's own sandbox off" "false" "$(jq .sandbox.enabled <<<"$settings")"
exactly "and hooks explicitly on, so that a repository's settings below cannot switch them off" "false" "$(jq .disableAllHooks <<<"$settings")"

out=$(env -i HOME="$REAL_HOME" PATH=/usr/bin:/bin CC_SANDBOX_INSTALL_SOURCE="$ROOT" CC_SANDBOX_INSTALL_DIR="$WORK/with space/sandbox" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh "$ROOT/install.sh" 2>&1; echo "exit $?")
check "a destination a shell would split is refused, since the settings name it unquoted" "may hold only letters, digits" "$out"
exactly "with exit 1" "exit 1" "$(tail -n 1 <<<"$out")"

before=$(cat "$DEST/INSTALLED")
mkdir -p "$WORK/broken" && (cd "$ROOT" && tar -cf - --exclude node_modules --exclude test .) | tar -xf - -C "$WORK/broken"
rm "$WORK/broken/bin/claude-sandbox-prefix"
out=$(install "$WORK/broken")
check "a source without the prefix is not installed" "has no bin/claude-sandbox-prefix" "$out"
check "and fails" "exit 1" "$out"
check "leaving the installed copy as it was" "$before" "$(cat "$DEST/INSTALLED")"
check "with its prefix" "present" "$([[ -x $DEST/bin/claude-sandbox-prefix ]] && echo present || echo absent)"
cp "$ROOT/bin/claude-sandbox-prefix" "$WORK/broken/bin/" && chmod -x "$WORK/broken/bin/nosandbox"
out=$(install "$WORK/broken")
check "nor is a source whose nosandbox cannot run" "has no bin/nosandbox" "$out"
exactly "with exit 1" "exit 1" "$(tail -n 1 <<<"$out")"
chmod +x "$WORK/broken/bin/nosandbox" && chmod -x "$WORK/broken/bin/claude-sandbox-file-check"
out=$(install "$WORK/broken")
check "nor is a source whose file check cannot run" "has no bin/claude-sandbox-file-check" "$out"
rm "$WORK/broken/lib/file-check.ts" && chmod +x "$WORK/broken/bin/claude-sandbox-file-check"
check "or that lacks what the file check runs" "has no lib/file-check.ts" "$(install "$WORK/broken")"

if mkdir "$DEST.installing"; then
    out=$(install "$ROOT")
    check "an install while another runs is refused" "another install into $DEST is running" "$out"
    exactly "with exit 1" "exit 1" "$(tail -n 1 <<<"$out")"
    check "and leaves the lock of the one running" "present" "$([[ -d $DEST.installing ]] && echo present || echo absent)"
    out=$(env -i HOME="$REAL_HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin \
        CC_SANDBOX_INSTALL_SOURCE="$ROOT" CC_SANDBOX_INSTALL_DIR="$DEST/" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh "$ROOT/install.sh" 2>&1; echo "exit $?")
    check "a destination given with a trailing slash meets the same lock" "another install into $DEST is running" "$out"
    exactly "with exit 1" "exit 1" "$(tail -n 1 <<<"$out")"
    check "and leaves it in place" "present" "$([[ -d $DEST.installing ]] && echo present || echo absent)"
    rmdir "$DEST.installing"
else
    FAIL=$((FAIL + 1))
    echo "FAIL the lock fixture could not be created"
fi
out=$(env -i HOME="$REAL_HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin \
    CC_SANDBOX_INSTALL_SOURCE="$ROOT" CC_SANDBOX_INSTALL_DIR="$DEST/" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh "$ROOT/install.sh" 2>&1; echo "exit $?")
check "a destination with a trailing slash installs, its lock beside it" "exit 0" "$out"

# NODE_OPTIONS can name a file in the copy being replaced, which is gone while the copies are moved.
echo 'globalThis.preloaded = true' >"$DEST/preload.js"
mkdir -p "$WORK/marked" && (cd "$ROOT" && tar -cf - --exclude node_modules --exclude test .) | tar -xf - -C "$WORK/marked" && touch "$WORK/marked/marker"
out=$(env -i HOME="$REAL_HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin NODE_OPTIONS="--require \"$DEST/preload.js\"" \
    CC_SANDBOX_INSTALL_SOURCE="$WORK/marked" CC_SANDBOX_INSTALL_DIR="$DEST" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh "$ROOT/install.sh" 2>&1; echo "exit $?")
exactly "an update whose NODE_OPTIONS preloads a file from the installed copy installs" "exit 0" "$(tail -n 1 <<<"$out")"
check "and puts the new copy in place" "present" "$([[ -e $DEST/marker ]] && echo present || echo absent)"
check "without the old one's files" "absent" "$([[ -e $DEST/preload.js ]] && echo present || echo absent)"

first=$(helper_pid)
mkdir -p "$WORK/changed" && (cd "$ROOT" && tar -cf - --exclude node_modules --exclude test .) | tar -xf - -C "$WORK/changed"
echo '// changed' >> "$WORK/changed/lib/decide.ts"
mkdir -p "$WORK/brew/opt/bash"
out=$(install "$WORK/changed")
check "an update over the running copy installs" "exit 0" "$out"
check "and, with Homebrew's bash installed but Apple's found first, says to put Homebrew's ahead" \
    "but the sandbox needs bash 5: put $WORK/brew/bin ahead of it on PATH" "$out"
check "the next call runs" "after update" "$(bash_call 'echo after update')"
check "on a new helper" "new" "$([[ $(helper_pid) != "$first" ]] && echo new || echo same)"
check "running the new code" "// changed" "$(tail -n 1 "$DEST/lib/decide.ts")"
check "and the update reused the installed Node" "v24.22.2" "$("$DEST/node/bin/node" --version)"

# The bash running this suite, which is 5, found first on the terminal's PATH.
mkdir -p "$WORK/bash5" && ln -s "$BASH" "$WORK/bash5/bash"
rm "$WORK/linked-bin/claude-sandbox" && echo "of another program" > "$WORK/linked-bin/claude-sandbox"
out=$(TERMINAL_PATH="$WORK/bash5:/usr/bin:/bin:/usr/sbin:/sbin" install "$ROOT")
check "an install leaves another program's claude-sandbox as it is" "left $WORK/linked-bin/claude-sandbox as it is" "$out"
check "with its content" "of another program" "$(cat "$WORK/linked-bin/claude-sandbox")"
rm "$WORK/linked-bin/claude-sandbox"
check "an install from a terminal whose PATH finds bash 5 installs" "exit 0" "$out"
check "and says nothing about bash" "absent" "$(grep -q 'needs bash 5' <<<"$out" && echo present || echo absent)"

# From GitHub, through a stub curl that records the URLs it is asked for: it answers the latest
# release from the file CURL_LATEST names, and that release's own install.sh with one that says
# what it was given. Anything else fails, as curl -f does on a 404.
mkdir -p "$WORK/stub-curl"
cat > "$WORK/stub-curl/curl" <<'STUB'
#!/bin/sh
for url; do :; done
printf '%s\n' "$url" >> "$CURL_CALLS"
case $url in
    */releases/latest) cat "$CURL_LATEST" ;;
    https://raw.githubusercontent.com/*/install.sh) echo 'echo "the release install.sh, given $1"' ;;
    *) exit 22 ;;
esac
STUB
chmod +x "$WORK/stub-curl/curl"
printf '{"tag_name": "v1.2.3"}\n' > "$WORK/latest.json"
# from_github [ref] — runs install.sh piped into sh, as the README's command does.
from_github() {
    : > "$WORK/curl-calls"
    env -i HOME="$REAL_HOME" PATH=/usr/bin:/bin:/usr/sbin:/sbin CURL_CALLS="$WORK/curl-calls" CURL_LATEST="${CURL_LATEST:-$WORK/latest.json}" \
        CC_SANDBOX_INSTALL_CURL="$WORK/stub-curl/curl" CC_SANDBOX_INSTALL_DIR="$WORK/from-github/sandbox" CC_SANDBOX_BIN_DIR="$WORK/linked-bin" /bin/sh -s ${1+"$1"} < <(cat "$ROOT/install.sh") 2>&1
    echo "exit $?"
}
mkdir -p "$WORK/from-github"
out=$(from_github)
check "given no ref, install.sh asks GitHub for the latest release" "https://api.github.com/repos/Baune8D/claude-code-sandbox/releases/latest" "$(cat "$WORK/curl-calls")"
check "and downloads that release's own install.sh, at its tag" "https://raw.githubusercontent.com/Baune8D/claude-code-sandbox/v1.2.3/install.sh" "$(cat "$WORK/curl-calls")"
check "which it says it installs" "installing v1.2.3, the newest release" "$out"
check "and runs with the tag" "the release install.sh, given v1.2.3" "$out"
exactly "and exits as that script does" "exit 0" "$(tail -n 1 <<<"$out")"
out=$(CURL_LATEST="$WORK/no-such-file" from_github)
check "with no release, it says how to name a ref" "has no release yet" "$out"
exactly "and exits 1" "exit 1" "$(tail -n 1 <<<"$out")"
check "and downloads no install.sh" "absent" "$(grep -q 'install.sh' "$WORK/curl-calls" && echo present || echo absent)"
out=$(from_github main)
check "a ref given is the one it downloads" "https://codeload.github.com/Baune8D/claude-code-sandbox/tar.gz/main" "$(cat "$WORK/curl-calls")"
check "and no release is looked up" "absent" "$(grep -q '/releases' "$WORK/curl-calls" && echo present || echo absent)"
exactly "a download that fails fails the install" "exit 22" "$(tail -n 1 <<<"$out")"
check "and leaves nothing where it would have installed" "absent" "$([[ -e $WORK/from-github/sandbox ]] && echo present || echo absent)"

# claude-sandbox update, on the installed copy: it hands over to the newest release's installer when
# that is newer, and leaves the copy alone when it is not.
update() {
    : > "$WORK/curl-calls"
    env HOME="$FAKE_HOME" CURL_CALLS="$WORK/curl-calls" CURL_LATEST="${CURL_LATEST:-$WORK/latest.json}" CC_SANDBOX_INSTALL_CURL="$WORK/stub-curl/curl" \
        CC_SANDBOX_BIN_DIR="$WORK/linked-bin" "$DEST/bin/claude-sandbox" update "$@" 2>&1
    echo "exit $?"
}
version=$(jq -r .version "$ROOT/package.json")
before=$(cat "$DEST/INSTALLED")
printf '{"tag_name": "v999.0.0"}\n' > "$WORK/newer.json"
out=$(CURL_LATEST="$WORK/newer.json" update)
check "claude-sandbox update runs the newest release's own installer" "the release install.sh, given v999.0.0" "$out"
exactly "and exits as it does" "exit 0" "$(tail -n 1 <<<"$out")"
printf '{"tag_name": "v%s"}\n' "$version" > "$WORK/same.json"
out=$(CURL_LATEST="$WORK/same.json" update)
check "with the newest release installed, it has nothing to update" "the newest release is $version: nothing to update" "$out"
check "and downloads no installer" "absent" "$(grep -q 'install.sh' "$WORK/curl-calls" && echo present || echo absent)"
out=$(update main)
check "a ref named is the one it downloads" "tar.gz/main" "$(cat "$WORK/curl-calls")"
exactly "and a download that fails fails the update" "exit 22" "$(tail -n 1 <<<"$out")"
exactly "leaving the installed copy as it was" "$before" "$(cat "$DEST/INSTALLED")"
check "a sandboxed call cannot update the sandbox, and says where to" "run this in a terminal" "$(bash_call "$(printf %q "$DEST/bin/claude-sandbox") update")"
# A repository that asks for a newer copy.
cp "$FAKE_HOME/.claude/settings.json" "$WORK/user-settings.json"
jq '.sandbox.minimumVersion = "999.0.0"' "$WORK/user-settings.json" > "$FAKE_HOME/.claude/settings.json"
check "settings that ask for a newer sandbox refuse every call, saying how to update" "asks for claude-code-sandbox 999.0.0 or newer, and $version is installed" "$(bash_call 'echo ran')"
cp "$WORK/user-settings.json" "$FAKE_HOME/.claude/settings.json"
check "and one that asks for no more runs" "ran" "$(bash_call 'echo ran')"

exactly "the suite left the real ~/.local/bin as it was" "$REAL_LINK" "$(readlink "$REAL_HOME/.local/bin/claude-sandbox" || echo none)"

echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]

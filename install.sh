#!/bin/sh
# Installs claude-code-sandbox, or updates it:
#
#     curl -fsSL https://raw.githubusercontent.com/Baune8D/claude-code-sandbox/main/install.sh | sh
#
# It installs into ~/.local/share/claude-code-sandbox, or the folder CC_SANDBOX_INSTALL_DIR names.
# Claude Code expands nothing in CLAUDE_CODE_SHELL_PREFIX, $HOME included, so the settings this
# writes next to the copy, claude-settings.json, name it by its absolute path. Merging them into
# your own settings, or copying them into the managed settings, is left to you: see the README.
#
# The copy is self-contained: this repository at the newest release, or at the ref an argument
# names, such as main or a commit, with the sandbox-runtime it pins and a Node of its own, so
# nothing is looked up on PATH. The INSTALLED file it writes is what tells the prefix, the guard
# and the helper that they are an installed copy. A helper still running from the copy this one
# replaces sees its files change and gives way to a new one at the next call.
#
# For trying a change before it is released: CC_SANDBOX_INSTALL_SOURCE names a local checkout to
# install from. CC_SANDBOX_INSTALL_CURL names another curl, for the suite.
#
# The one prerequisite it does not bring is bash 5, which the prefix and the guard need. It installs
# without it, and when the bash this terminal finds is older, its last line says what to run.
set -eu

DEST="${CC_SANDBOX_INSTALL_DIR:-$HOME/.local/share/claude-code-sandbox}"
while [ "$DEST" != / ] && [ "${DEST%/}" != "$DEST" ]; do DEST="${DEST%/}"; done
REPO="Baune8D/claude-code-sandbox"
REF="${1:-}"
NODE_VERSION="v24.22.2"
NODE_SHA256="1f5ac075be50bed4780ea3be19a007fda95ea4d527d28d76d0b91de47d915115"

say() { echo "install-sandbox: $*" >&2; }

[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || {
    say "claude-code-sandbox is built on macOS's Seatbelt, and runs on Apple Silicon; this is $(uname -s) $(uname -m)"
    exit 1
}
# The settings name the copy's files unquoted, in CLAUDE_CODE_SHELL_PREFIX and in the session hook's
# command, which a shell reads, so the path holds nothing a shell would split or expand.
case $DEST in
    /*) ;;
    *) say "the folder to install into must be an absolute path, not $DEST"; exit 1 ;;
esac
case $DEST in
    *[!A-Za-z0-9._/+-]*) say "the folder to install into may hold only letters, digits and . _ / + -, not $DEST"; exit 1 ;;
esac

# fetch <url> — the body, through the system's curl, which no .curlrc changes.
fetch() { "${CC_SANDBOX_INSTALL_CURL:-/usr/bin/curl}" -q -fsSL --proto '=https' "$1"; }

# No ref: the newest release, installed by its own install.sh at its tag, since this one is main's
# and can require files an older release does not have. That script is given the tag, so it looks
# nothing up again.
if [ -z "$REF" ] && [ -z "${CC_SANDBOX_INSTALL_SOURCE:-}" ]; then
    tag="$(fetch "https://api.github.com/repos/$REPO/releases/latest" | /usr/bin/jq -r '.tag_name // empty')" || tag=""
    [ -n "$tag" ] || { say "$REPO has no release yet: give the ref to install, such as main, as | sh -s main"; exit 1; }
    script="$(fetch "https://raw.githubusercontent.com/$REPO/$tag/install.sh")"
    say "installing $tag, the newest release"
    exec /bin/sh -c "$script" install.sh "$tag"
fi

parent="$(dirname "$DEST")"
[ -d "$parent" ] || mkdir -p "$parent" 2> /dev/null || true
if [ ! -d "$parent" ] || [ ! -w "$parent" ]; then
    say "creating $parent for $(id -un), which needs sudo this once"
    sudo mkdir -p "$parent"
    sudo chown "$(id -un)" "$parent"
fi

# Built beside the destination and moved into place at the end, so an install that fails leaves
# the working copy as it was, and the swap is a rename on one filesystem. An update that stops
# between its two renames, by a failure or a signal, puts the previous copy back.
# One install at a time per destination, so two cannot swap into each other.
lock="$DEST.installing"
mkdir "$lock" 2> /dev/null || { say "another install into $DEST is running (or left $lock behind)"; exit 1; }
work="$(mktemp -d "$parent/.sandbox-install.XXXXXX")" || { rmdir "$lock"; exit 1; }
new="$work/sandbox"

# move_to <from> <to>: rename(2), through the new copy's Node, which fails where the destination
# is taken by anything but an empty folder. mv would move the folder into one that exists
# instead. No environment is passed, so no NODE_OPTIONS can have it load a file it is moving.
move_to() { /usr/bin/env -i "$new/node/bin/node" -e 'require("fs").renameSync(process.argv[1], process.argv[2])' "$1" "$2" 2> /dev/null; }

# An install that did not publish its copy keeps the previous one: back in place, beside it when
# something else took the destination in the meantime, or where it is when neither works.
published=false
publishing=false
finish() {
    status=$?
    keep=false
    # The new copy gone from staging once its rename began: a signal arrived after that rename,
    # so the install is in place and succeeded.
    if ! $published && $publishing && [ ! -e "$new" ]; then
        published=true
        status=0
        say "installed $version into $DEST before it was stopped"
    fi
    if ! $published && [ -e "$work/previous" ]; then
        if move_to "$work/previous" "$DEST"; then
            :
        elif move_to "$work/previous" "$DEST.previous.$$"; then
            say "kept the copy this install would have replaced at $DEST.previous.$$"
        else
            keep=true
            say "kept the copy this install would have replaced at $work/previous"
        fi
    fi
    $keep || rm -rf "$work"
    rmdir "$lock" 2> /dev/null
    exit "$status"
}
trap finish EXIT
trap 'exit 1' INT TERM

if [ -n "${CC_SANDBOX_INSTALL_SOURCE:-}" ]; then
    mkdir "$new"
    (cd "$CC_SANDBOX_INSTALL_SOURCE" && /usr/bin/tar -cf - --exclude node_modules --exclude test --exclude .git --exclude .github .) > "$work/source.tar"
    /usr/bin/tar -xf "$work/source.tar" -C "$new"
    version="local $(date -u +%Y-%m-%dT%H:%M:%SZ)"
else
    fetch "https://codeload.github.com/$REPO/tar.gz/$REF" > "$work/source.tgz"
    mkdir "$new"
    /usr/bin/tar -xzf "$work/source.tgz" -C "$new" --strip-components 1
    rm -rf "$new/test" "$new/node_modules" "$new/.github"
    version="$REF"
fi

# Node: the one already installed when it is the pinned version, otherwise the pinned download,
# checked against the checksum pinned above rather than one fetched from the same server.
mkdir "$new/node"
if [ -x "$DEST/node/bin/node" ] && [ "$("$DEST/node/bin/node" --version)" = "$NODE_VERSION" ]; then
    (cd "$DEST/node" && /usr/bin/tar -cf - .) | /usr/bin/tar -xf - -C "$new/node"
else
    archive="node-$NODE_VERSION-darwin-arm64.tar.xz"
    fetch "https://nodejs.org/dist/$NODE_VERSION/$archive" > "$work/$archive"
    [ "$(/usr/bin/shasum -a 256 "$work/$archive" | cut -d ' ' -f 1)" = "$NODE_SHA256" ] || { say "$archive does not have the checksum pinned in this script"; exit 1; }
    /usr/bin/tar -xJf "$work/$archive" -C "$new/node" --strip-components 1
fi

# Only sandbox-runtime and what it needs, at the versions package-lock.json pins, and no install
# scripts: it has none it needs on macOS.
(cd "$new" && ./node/bin/node ./node/lib/node_modules/npm/bin/npm-cli.js ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
# The fix for sandbox-runtime's tunnel that its next release is to bring, see the file.
(cd "$new" && ./node/bin/node lib/patch-sandbox-runtime.ts) || { say "sandbox-runtime could not be patched, so the installed copy stays"; exit 1; }

# A copy that is not whole replaces nothing: the streamed copies above cannot report a failed
# first half, so their result is checked instead.
for required in bin/claude-sandbox-prefix bin/claude-sandbox-guard bin/nosandbox bin/claude-sandbox-file-check lib/helper-client.sh \
    lib/daemon.ts lib/daemon-process.ts lib/decide.ts lib/policy.ts lib/command-text.ts lib/host.ts lib/file-check.ts lib/describe.ts \
    hooks/session-context.sh policy/extra-rules.sb policy/settings.json node_modules/@anthropic-ai/sandbox-runtime/package.json; do
    case $required in
        bin/*) [ -f "$new/$required" ] && [ -x "$new/$required" ] ;;
        *) [ -f "$new/$required" ] && [ -r "$new/$required" ] ;;
    esac || { say "the new copy has no $required, so the installed one stays"; exit 1; }
done
[ "$("$new/node/bin/node" --version 2> /dev/null)" = "$NODE_VERSION" ] || { say "the new copy's Node is not $NODE_VERSION, so the installed one stays"; exit 1; }

# The Claude Code settings that switch the sandbox on, with this copy's paths. The guard's and the
# file check's hooks are in exec form, so that they run without the prefix and can report one that
# is broken; the session hook needs no such thing, and runs as a shell command. A permission rule
# names an absolute path with a leading //. The Edit denies keep Claude's own Edit and Write tools
# out of the copy and the user's policy folder should the file check be missing, which then lets
# every call through. disableAllHooks is false so that, from a level above a repository's settings,
# such as --settings, a repository's true cannot switch the guard and the file check off.
/usr/bin/jq -n --arg root "$DEST" '
    def hook($cmd; $args): {type: "command", command: ($root + $cmd), args: $args};
    {
      env: {CLAUDE_CODE_SHELL_PREFIX: ($root + "/bin/claude-sandbox-prefix")},
      permissions: {
        ask: ["Bash(dangerouslyDisableSandbox:true)", "Bash(nosandbox *)"],
        deny: ["Edit(/" + $root + "/**)", "Edit(~/.config/claude-code-sandbox/**)"]
      },
      sandbox: {enabled: false},
      disableAllHooks: false,
      hooks: {
        SessionStart: [{hooks: [{type: "command", command: ($root + "/hooks/session-context.sh")}]}],
        UserPromptSubmit: [{hooks: [hook("/bin/claude-sandbox-guard"; ["prompt"])]}],
        PreToolUse: [
          {matcher: "Bash|Monitor", hooks: [hook("/bin/claude-sandbox-guard"; ["pre-tool"])]},
          {matcher: "Read|Edit|MultiEdit|Write|NotebookEdit|Grep|Glob", hooks: [hook("/bin/claude-sandbox-file-check"; [])]}
        ],
        PostToolUse: [{matcher: "Bash|Monitor", hooks: [hook("/bin/claude-sandbox-guard"; ["post-tool"])]}],
        PostToolUseFailure: [{matcher: "Bash|Monitor", hooks: [hook("/bin/claude-sandbox-guard"; ["post-tool"])]}]
      }
    }' > "$new/claude-settings.json"

printf '%s\n' "$version" > "$new/INSTALLED"

[ -e "$DEST" ] && mv "$DEST" "$work/previous"
publishing=true
move_to "$new" "$DEST" || { say "the new copy could not be moved to $DEST, which something else may have taken, so nothing was replaced"; exit 1; }
published=true
say "installed $version into $DEST"
say "to switch it on, add $DEST/claude-settings.json to your Claude Code settings: see the README's Switching it on"

# The prefix and the guard refuse every Bash call under a bash older than 5, and they get the one
# #!/usr/bin/env bash finds, on this terminal's PATH for a Claude Code started from it. Last, and
# only a notice: the copy is whole without it, and works once bash 5 is found. Asked with the
# prefix's own test, and only the marked line is the answer, since a file BASH_ENV names runs first
# and may print.
marker=install-sandbox-older-bash:
# shellcheck disable=SC2016  # the program is for bash to expand, not this shell
probe=$(/usr/bin/env bash -c '(( BASH_VERSINFO[0] >= 5 )) || printf "\n%s%s %s\n" "$1" "$BASH" "$BASH_VERSION"' bash "$marker" 2> /dev/null) || probe=""
older=${probe##*"$marker"}
if [ "$older" != "$probe" ]; then
    brew_prefix="${HOMEBREW_PREFIX:-/opt/homebrew}"
    if [ -d "$brew_prefix/opt/bash" ]; then
        say "bash on PATH is $older, but the sandbox needs bash 5: put $brew_prefix/bin ahead of it on PATH"
    else
        say "bash on PATH is $older, but the sandbox needs bash 5: install it with 'brew install bash'"
    fi
fi

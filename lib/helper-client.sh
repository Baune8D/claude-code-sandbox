# Reaching the sandbox helper over its socket, for claude-sandbox-prefix and claude-sandbox-guard.
# Each function that fails prints why and returns 1.
#
# Everything that decides what runs outside the sandbox stays in the socket's folder: the reply
# too, since a process a sandboxed call left running could rewrite a reply in $TMPDIR. curl is
# the system's, not whichever a folder on PATH that the sandbox may write offers, and runs with -q, so
# that a developer's .curlrc cannot change the reply.

# shellcheck shell=bash

# helper_config_dir — the Claude Code configuration folder of the session: CLAUDE_CONFIG_DIR without
# a trailing slash, or ~/.claude, as the helper names it.
helper_config_dir() {
    local dir=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
    while [[ $dir == ?*/ ]]; do dir=${dir%/}; done
    printf '%s\n' "$dir"
}

# helper_project <folder> — the project a session belongs to, from a folder of it, as projectOf in
# lib/host.ts finds it: the CC_SANDBOX_PROJECT the activation in the project's own settings names,
# so that a command run elsewhere stays the project's, or the root of the repository the folder is
# in, or the folder itself, its links resolved. git is the system's, not whichever a folder on PATH
# that the sandbox may write offers.
helper_project() {
    local top
    if [[ ${CC_SANDBOX_PROJECT-} == /* ]]; then
        (cd "$CC_SANDBOX_PROJECT" 2>/dev/null && pwd -P) || printf '%s\n' "$CC_SANDBOX_PROJECT"
    elif top=$(/usr/bin/git -C "$1" rev-parse --show-toplevel 2>/dev/null) && [[ -n $top ]]; then
        printf '%s\n' "$top"
    else
        (cd "$1" 2>/dev/null && pwd -P) || printf '%s\n' "$1"
    fi
}

# helper_socket <config dir> <project> — the socket of the helper for that project of that
# configuration folder. Each has a helper of its own, which reads their settings and runs a proxy
# with their domains, so sessions of two projects or accounts neither share a configuration nor swap
# each other's proxy. The name is a checksum of both, short since a socket path holds at most 104
# bytes on macOS; a helper refuses a call from another, so two with the same checksum cannot share one.
helper_socket() {
    local crc
    crc=$(printf '%s\n%s' "$1" "$2" | /usr/bin/cksum) || return 1
    printf '%s/.cache/claude-sandbox/%06x.sock\n' "$HOME" "$(( ${crc%% *} % 16777216 ))"
}

# helper_locations <bin folder> <folder> — prints the socket, the helper, the node to run it with, the
# configuration folder and the project of the folder, one per line. An installed copy, which has an
# INSTALLED file next to its bin folder, uses their socket and its own helper and node:
# CC_SANDBOX_SOCKET and CC_SANDBOX_DAEMON are for the test suites, which run from a checkout, and a
# repository's settings could set them too.
helper_locations() {
    local root=${1%/*} dir project socket
    dir=$(helper_config_dir)
    project=$(helper_project "$2")
    socket=$(helper_socket "$dir" "$project")
    if [[ -f $root/INSTALLED ]]; then
        printf '%s\n' "$socket" "$root/lib/daemon.ts" "$root/node/bin/node" "$dir" "$project"
    else
        printf '%s\n' "${CC_SANDBOX_SOCKET:-$socket}" "${CC_SANDBOX_DAEMON:-$root/lib/daemon.ts}" node "$dir" "$project"
    fi
}

# helper_folder_check <socket> — creates the socket's folder when missing, and fails when it is
# not a folder of the user's own.
helper_folder_check() {
    local socket=$1 dir=${1%/*}
    [[ $socket == /* ]] || { echo "the helper's socket must be an absolute path"; return 1; }
    if [[ ! -d $dir ]]; then
        mkdir -p "${dir%/*}" 2>/dev/null
        mkdir -m 700 "$dir" 2>/dev/null || [[ -d $dir ]] || { echo "could not create $dir"; return 1; }
    fi
    [[ -d $dir && ! -L $dir && -O $dir ]] || { echo "$dir is not a folder of the user's own"; return 1; }
}

# helper_request <socket> <daemon> <node> <path> <json body> <reply file> <project> — writes the
# helper's reply to the file, each field ended by a NUL. Starts a helper for the project when none
# answers or the one that does asks to be replaced. A start that fails, or is killed, may still leave a helper another call
# started, so it asks again before giving up.
helper_request() {
    local socket=$1 daemon=$2 node=$3 path=$4 body=$5 out=$6 project=$7 attempt first start_failed=false
    for attempt in 1 2 3; do
        if printf '%s' "$body" | /usr/bin/curl -q -sS --max-time 30 --unix-socket "$socket" -H 'content-type: application/json' \
            --data-binary @- "http://sandbox-helper$path" > "$out" 2>/dev/null; then
            first=
            IFS= read -r -d '' first < "$out"
            [[ -n $first && $first != restart ]] && return 0
        fi
        [[ $attempt == 3 ]] || "$node" --disable-warning=ExperimentalWarning "$daemon" --spawn "$socket" "$project" > /dev/null 2>&1 || start_failed=true
    done
    : > "$out"
    if $start_failed; then
        echo "the sandbox helper did not start (see $socket.log)"
    else
        echo "the sandbox helper could not be reached at $socket"
    fi
    return 1
}

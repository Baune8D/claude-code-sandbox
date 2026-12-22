#!/usr/bin/env bash

# Suite for claude-sandbox-file-check, without a sandbox:
#
#     bash test/file-check.test.sh
#
# The check runs from this checkout against a home folder, a policy and repositories of its own,
# and is given hook input as Claude Code gives it for Read, Write, Edit, NotebookEdit, Grep and Glob.

set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0
SKIP=0
WORK="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$WORK"' EXIT

FAKE_HOME="$WORK/home"
APP="$FAKE_HOME/Code/app"
OTHER="$FAKE_HOME/Code/other"
mkdir -p "$APP" "$OTHER" "$WORK/outside" "$FAKE_HOME/.npm" "$FAKE_HOME/.claude/plans" "$FAKE_HOME/.claude/projects/p" "$FAKE_HOME/.claude/backups" "$FAKE_HOME/Documents"
for repo in "$APP" "$OTHER"; do git init -q "$repo"; done
ln -s "$WORK/outside" "$APP/link"
ln -s "$FAKE_HOME/.npm" "$WORK/npm-alias"
ln -s "$FAKE_HOME/Documents" "$APP/docs"
# Links a sandboxed command could make in a checkout, to the home folder and to /.
ln -s "$FAKE_HOME" "$APP/up"
ln -s / "$APP/root"
# A folder whose name looks like a pattern, as Next.js's [id] folders do, with a link below it.
mkdir -p "$APP/[id]" && ln -s "$FAKE_HOME/Documents" "$APP/[id]/docs"
# Links to paths that do not exist: a file outside every open folder, and a folder.
ln -s "$FAKE_HOME/.gradle/gradle.properties" "$APP/config-link"
ln -s "$FAKE_HOME/missing" "$APP/missing-dir"
# A link into a closed folder, for a .. after it, which the kernel resolves past the link.
mkdir -p "$FAKE_HOME/Documents/child" && ln -s "$FAKE_HOME/Documents/child" "$APP/jump"
# A repository whose denied folder is a link back to the repository itself.
mkdir -p "$FAKE_HOME/Code/third" && ln -s "$FAKE_HOME/Code/third" "$FAKE_HOME/Code/third/up"
# The policy opens no temporary folder, so that the suite's own, wherever mktemp puts it, is outside.
# It closes the stand-in home folder for reading, as the real one closes /Users, and opens ~/Code
# again; what Claude Code's own features need of the configuration folder the sandbox opens itself.
# HOME_POLICY opens the whole home folder for writing, for the sandbox's own files.
# Each policy is the managed settings of a folder of its own, which counts however the project is
# trusted.
POLICY="$WORK/managed/managed-settings.json"
HOME_POLICY="$WORK/home-managed/managed-settings.json"
mkdir -p "$WORK/managed" "$WORK/home-managed"
policy() {
    jq -n --argjson write "$1" '{sandbox: {filesystem: {denyRead: ["~", "~/.claude/backups", "~/Code/third/up"], allowRead: ["~/Code", "~/.npm"],
                                                        allowWrite: $write, denyWrite: ["~/.npm/secret", "~/.npm/never", "~/Code/third/up", "~/.npm/locked/**"]},
                                           network: {allowedDomains: []}}}'
}
policy '["~/Code", "~/.npm"]' > "$POLICY"
policy '["~"]' > "$HOME_POLICY"
# A session of another account sets CLAUDE_CONFIG_DIR for everything it starts; the cases name their own.
unset CC_SANDBOX_DAEMON CLAUDE_CONFIG_DIR CC_SANDBOX_PROJECT CC_SANDBOX_USER_SETTINGS CC_SANDBOX_CLAUDE_JSON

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

# The exit status, the last line file_check prints, compared whole: check would take exit 20 or
# exit 255 for exit 2, and only exit 2 blocks the call.
exits() {
    exactly "$1" "exit $2" "${3##*$'\n'}"
}

# A case this machine cannot show, as a disk that tells letter case apart, or Linux, which has no
# data volume: named, and counted in the summary, so a green run elsewhere does not read as one
# that showed it.
skip() {
    SKIP=$((SKIP + 1))
    printf 'SKIP %s\n' "$1"
}

# input <tool> <path> [cwd] — the hook's input for a call of the tool on the path.
input() {
    local field=file_path
    [[ $1 == NotebookEdit ]] && field=notebook_path
    jq -cn --arg tool "$1" --arg path "$2" --arg cwd "${3-$APP}" --arg field "$field" --arg transcript "$FAKE_HOME/.claude/projects/p/s-1.jsonl" \
        '{session_id: "s-1", transcript_path: $transcript, cwd: $cwd, permission_mode: "auto", hook_event_name: "PreToolUse",
          tool_name: $tool, tool_use_id: "toolu_1", tool_input: {($field): $path}}'
}

# file_check [input] — runs the check as Claude Code runs the hook, and prints its stderr and exit code.
CHECK="$ROOT/bin/claude-sandbox-file-check"
file_check() {
    HOME="$FAKE_HOME" CC_SANDBOX_MANAGED_DIR="$(dirname "${POLICY_SETTING-$POLICY}")" CC_SANDBOX_SOCKET="$FAKE_HOME/.cache/claude-sandbox/daemon.sock" \
        "${CHECK_SETTING-$CHECK}" <<<"$1" 2>&1
    echo "exit $?"
}

exactly "a write in the session's checkout passes, and says nothing" "exit 0" "$(file_check "$(input Write "$APP/src/new/a.ts")")"
exactly "so does an edit" "exit 0" "$(file_check "$(input Edit "$APP/README.md")")"
exactly "and a MultiEdit, the legacy form of Edit" "exit 0" "$(file_check "$(input MultiEdit "$APP/README.md")")"
exits "which is refused outside as Edit is" 2 "$(file_check "$(input MultiEdit "$FAKE_HOME/.zshrc")")"
exactly "and a notebook edit" "exit 0" "$(file_check "$(input NotebookEdit "$APP/nb.ipynb")")"
exactly "so does a write in another checkout, for changes across repositories" "exit 0" "$(file_check "$(input Write "$OTHER/a.md")")"
exactly "and in a checkout from a session that started outside every folder the policy opens" "exit 0" \
    "$(file_check "$(input Write "$APP/a.md" "$WORK/outside")")"
exactly "a write where the policy opens a path passes" "exit 0" "$(file_check "$(input Write "$FAKE_HOME/.npm/_logs/a.log")")"
exactly "a path is matched with its links resolved, as /tmp is /private/tmp" "exit 0" "$(file_check "$(input Write "$WORK/npm-alias/new/a.log")")"
# Claude Code's own features work where the configuration closes the home folder: Claude's tools
# write the plans, auto memory and the developer's own setup, and read the folder, the transcripts and
# the output Claude is told to read among it, but for its secrets.
exactly "a plan passes, which only Claude's tools write, though the configuration closes the home folder" "exit 0" \
    "$(file_check "$(input Write "$FAKE_HOME/.claude/plans/s-1-drafts/plan-for-review.md")")"
exactly "so does auto memory, which only Claude's tools write" "exit 0" "$(file_check "$(input Write "$FAKE_HOME/.claude/projects/p/memory/MEMORY.md")")"
exactly "in any project's folder, since a worktree session saves to its repository's, not the one beside its transcript" "exit 0" \
    "$(file_check "$(input Write "$FAKE_HOME/.claude/projects/q/memory/MEMORY.md")")"
for own in CLAUDE.md skills/my-skill/SKILL.md agents/my-agent.md commands/my-command.md; do
    exactly "the developer's own ~/.claude/$own passes, which they edit with Claude" "exit 0" "$(file_check "$(input Write "$FAKE_HOME/.claude/$own")")"
done
exactly "a transcript can be read" "exit 0" "$(file_check "$(input Read "$FAKE_HOME/.claude/projects/p/s-1.jsonl")")"
exactly "and saved tool output, which Claude is told to read" "exit 0" "$(file_check "$(input Read "$FAKE_HOME/.claude/projects/p/s-1/tool-results/b1.txt")")"
exits "but not written" 2 "$(file_check "$(input Write "$FAKE_HOME/.claude/projects/p/s-1.jsonl")")"
for secret in .claude.json backups/b.json ide/7777.lock; do
    exits "the folder's ~/.claude/$secret stays closed to reads" 2 "$(file_check "$(input Read "$FAKE_HOME/.claude/$secret")")"
done
# The developer's configuration still decides over the defaults: a denyWrite closes a plan, and a
# credential file the transcripts.
mkdir -p "$WORK/denying-managed"
jq '.sandbox.filesystem.denyWrite += ["~/.claude/plans"] | .sandbox.credentials.files = [{mode: "deny", path: "~/.claude/projects"}]' "$POLICY" >"$WORK/denying-managed/managed-settings.json"
exits "a denyWrite of the plans closes them again" 2 \
    "$(POLICY_SETTING="$WORK/denying-managed/managed-settings.json" file_check "$(input Write "$FAKE_HOME/.claude/plans/plan.md")")"
exits "and a credential file the transcripts" 2 \
    "$(POLICY_SETTING="$WORK/denying-managed/managed-settings.json" file_check "$(input Read "$FAKE_HOME/.claude/projects/p/s-1.jsonl")")"

out=$(file_check "$(input Write "$FAKE_HOME/.zshrc")")
check "a write outside what a sandboxed command may write is refused" "$FAKE_HOME/.zshrc is outside what sandboxed commands may write" "$out"
exits "with exit 2, which blocks the call" 2 "$out"
check "and says what Claude can do instead" "ask the developer to paste the file in" "$out"
check "naming the way out the session hook names, not nosandbox" "dangerouslyDisableSandbox, which asks the developer first" "$out"
exactly "and nothing that starts with nosandbox" "" "$(grep -o nosandbox <<<"$out")"
exits "a notebook outside is refused too" 2 "$(file_check "$(input NotebookEdit "$WORK/outside/nb.ipynb")")"
exits "and so is the folder a session started in, when the policy does not open it, as for a command started there" 2 \
    "$(file_check "$(input Write "$WORK/outside/a.md" "$WORK/outside")")"
check "a deny inside an open folder is refused" "closed to sandboxed commands by ~/.npm/secret" "$(file_check "$(input Write "$FAKE_HOME/.npm/secret")")"
check "a link out of the checkout is refused" "$APP/link/a is outside" "$(file_check "$(input Write "$APP/link/a")")"
# On a disk that ignores case, as a Mac's does by default, another case names the same folder.
mkdir -p "$FAKE_HOME/.npm/secret"
if [[ -d $FAKE_HOME/.npm/SECRET ]]; then
    check "a deny holds whatever the case the path is written in" "closed to sandboxed commands by ~/.npm/secret" "$(file_check "$(input Write "$FAKE_HOME/.npm/SECRET/a")")"
else
    skip "a deny holds whatever the case the path is written in: this disk tells letter case apart"
fi
exactly "a tool other than the file tools is not checked, whatever its name" "exit 0" \
    "$(file_check "$(input mcp__files__write_file "$FAKE_HOME/.zshrc")")"
# Where the configuration opens the whole home folder, the files that decide what the sandbox does
# stay closed, and the rest of the configuration folder is the configuration's.
exactly "a configuration that opens the configuration folder lets a plan be written" "exit 0" \
    "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/.claude/plans/plan.md")")"
for own in settings.json remote-settings.json .claude.json; do
    exits "while Claude Code's $own stays refused" 2 "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/.claude/$own")")"
done
exits "and so does ~/.claude.json, the default folder's record of trusted projects" 2 "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/.claude.json")")"
exactly "but its plugins are the configuration's" "exit 0" "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/.claude/plugins/x/hooks.json")")"
exits "the helper's folder is refused, even where the policy opens the home folder" 2 \
    "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/.cache/claude-sandbox/tripped/s-1")")"
exactly "while the rest of the home folder passes there, as for a command" "exit 0" \
    "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/notes.md")")"

exactly "a read in a checkout passes" "exit 0" "$(file_check "$(input Read "$APP/src/a.ts")")"
exactly "so does a read in another folder allowRead opens inside the closed home folder" "exit 0" "$(file_check "$(input Read "$FAKE_HOME/.claude/plans/plan.md")")"
exactly "and outside every closed folder, as for a command" "exit 0" "$(file_check "$(input Read "$WORK/outside/a.log")")"
out=$(file_check "$(input Read "$FAKE_HOME/Documents/notes.md")")
check "a read the policy closes is refused, naming the deny" "$FAKE_HOME/Documents/notes.md is closed to sandboxed commands by ~" "$out"
exits "with exit 2" 2 "$out"
check "a deny inside an allowRead closes it again" "closed to sandboxed commands by ~/.claude/backups" "$(file_check "$(input Read "$FAKE_HOME/.claude/backups/a.json")")"
exits "a link into a closed folder is refused" 2 "$(file_check "$(input Read "$APP/docs/notes.md")")"
if [[ -d $FAKE_HOME/.claude/BACKUPS ]]; then
    check "a read deny holds whatever the case the path is written in" "closed to sandboxed commands by ~/.claude/backups" "$(file_check "$(input Read "$FAKE_HOME/.claude/BACKUPS/a.json")")"
else
    skip "a read deny holds whatever the case the path is written in: this disk tells letter case apart"
fi
check "a read of a relative path is refused rather than guessed" "not a plain absolute path" "$(file_check "$(input Read "src/a.ts")")"
# shellcheck disable=SC2088  # the literal ~ is the case: the check must refuse a path it would have to expand
check "so is a ~ path, which the check does not expand" "not a plain absolute path" "$(file_check "$(input Read "~/Code/app/a.ts")")"
exactly "a write the read lists close passes where allowWrite opens it, as for a command" "exit 0" \
    "$(POLICY_SETTING="$HOME_POLICY" file_check "$(input Write "$FAKE_HOME/Documents/notes.md")")"

# search <tool> <cwd> [path] — the hook's input for a Grep or Glob call, with a path or without one.
search() {
    jq -cn --arg tool "$1" --arg cwd "$2" --arg path "${3-}" '{session_id: "s-1", cwd: $cwd, hook_event_name: "PreToolUse", tool_name: $tool,
        tool_input: ({pattern: "**/*.ts"} + if $path == "" then {} else {path: $path} end)}'
}
for tool in Grep Glob; do
    exactly "$tool in a checkout passes" "exit 0" "$(file_check "$(search "$tool" "$APP" "$APP/src")")"
    exactly "$tool without a path passes in a session that started in a checkout" "exit 0" "$(file_check "$(search "$tool" "$APP")")"
    out=$(file_check "$(search "$tool" "$APP" "$FAKE_HOME/Documents")")
    check "$tool in a folder the policy closes is refused" "$FAKE_HOME/Documents is closed to sandboxed commands by ~" "$out"
    exits "with exit 2" 2 "$out"
    exits "$tool from the home folder is refused, as for grep -r there" 2 "$(file_check "$(search "$tool" "$APP" "$FAKE_HOME")")"
    exits "$tool without a path is refused in a session that started in a closed folder" 2 "$(file_check "$(search "$tool" "$FAKE_HOME/Documents")")"
    check "$tool with a relative path is refused rather than guessed" "not a plain absolute path" "$(file_check "$(search "$tool" "$APP" src)")"
    exits "$tool through a link in a checkout to the home folder is refused" 2 "$(file_check "$(search "$tool" "$APP" "$APP/up")")"
    check "$tool through a link to / is refused, since / holds the closed home folder" "would reach it" "$(file_check "$(search "$tool" "$APP" "$APP/root")")"
    check "$tool of / is refused" "would reach it" "$(file_check "$(search "$tool" "$APP" /)")"
    check "$tool of a folder with a closed one inside is refused" "holds ~/.claude/backups" "$(file_check "$(search "$tool" "$APP" "$FAKE_HOME/.claude")")"
    exactly "while $tool of an open folder inside it passes" "exit 0" "$(file_check "$(search "$tool" "$APP" "$FAKE_HOME/.claude/plans")")"
done
exits "a read through a link to the home folder is refused" 2 "$(file_check "$(input Read "$APP/up/.zshrc")")"
exits "a link below a folder named like a pattern is followed, not taken for one" 2 "$(file_check "$(input Read "$APP/[id]/docs/notes.md")")"
exactly "while a file in that folder passes" "exit 0" "$(file_check "$(input Read "$APP/[id]/page.tsx")")"
exits "and a write through the link is refused too" 2 "$(file_check "$(input Write "$APP/[id]/docs/new.md")")"
out=$(file_check "$(input Write "$APP/config-link")")
check "a write to a link that leads nowhere is refused, since where it leads cannot be checked" "cannot be followed" "$out"
exits "with exit 2" 2 "$out"
check "and so is a write below a folder link that leads nowhere" "cannot be followed" "$(file_check "$(input Write "$APP/missing-dir/new.md")")"
check "and a read through it" "cannot be followed" "$(file_check "$(input Read "$APP/config-link")")"
exactly "while a new file in a new folder in a checkout still passes" "exit 0" "$(file_check "$(input Write "$APP/brand/new/file.md")")"
check "a deny on a link to a folder above it closes that folder, as sandbox-runtime resolves a deny" "closed to sandboxed commands by ~/Code/third/up" \
    "$(file_check "$(input Read "$FAKE_HOME/Code/third/file")")"
check "for writes too" "closed to sandboxed commands by ~/Code/third/up" "$(file_check "$(input Write "$FAKE_HOME/Code/third/new.md")")"
check "a deny ending in /** closes the folder it names as well" "closed to sandboxed commands by ~/.npm/locked/**" "$(file_check "$(input Write "$FAKE_HOME/.npm/locked")")"
check "a .. after a link is refused rather than dropped as text, which would check the checkout" "not a plain absolute path" "$(file_check "$(input Read "$APP/jump/../notes.md")")"
check "and so is a write" "not a plain absolute path" "$(file_check "$(input Write "$APP/jump/../new.md")")"
if [[ -d /System/Volumes/Data$APP ]]; then
    check "a path under the data volume's own name for a folder is refused, a checkout's included" "/System/Volumes/Data" \
        "$(file_check "$(input Read "/System/Volumes/Data$APP/README.md")")"
    check "and a search of a folder that holds the data volume" "/System/Volumes/Data" "$(file_check "$(search Grep "$APP" /System)")"
else
    skip "paths under /System/Volumes/Data are refused: this machine has no data volume holding the checkout"
fi
exits "and so is a write" 2 "$(file_check "$(input Write "$APP/up/notes.md")")"
check "a deny holds for a file that does not exist yet, whatever its letter case" "closed to sandboxed commands by ~/.npm/never" "$(file_check "$(input Write "$FAKE_HOME/.npm/NEVER")")"

# Under another Claude Code configuration folder, Claude Code's own folders are that folder's, and so
# are its settings and trust record. It lies outside what the policy lets commands write. What it
# links into ~/.claude, as claude-code-accounts links CLAUDE.md and agents, is read through the links,
# but for its ide link, and the rest of ~/.claude is as the configuration has it.
CONFIG="$FAKE_HOME/.claude-other"
mkdir -p "$CONFIG/plans" "$FAKE_HOME/.claude/agents" "$FAKE_HOME/.claude/ide" "$FAKE_HOME/.claude/skills/shared" && echo x >"$FAKE_HOME/.claude/CLAUDE.md" || exit 1
ln -s "$FAKE_HOME/.claude/CLAUDE.md" "$CONFIG/CLAUDE.md" && ln -s "$FAKE_HOME/.claude/agents" "$CONFIG/agents" && ln -s "$FAKE_HOME/.claude/ide" "$CONFIG/ide" || exit 1
in_config() { CLAUDE_CONFIG_DIR="$CONFIG" file_check "$1"; }
exactly "under CLAUDE_CONFIG_DIR, that folder can be read, though the configuration closes the home folder" "exit 0" "$(in_config "$(input Read "$CONFIG/history.jsonl")")"
exactly "and a plan in it written" "exit 0" "$(in_config "$(input Write "$CONFIG/plans/plan.md")")"
exits "but not its login file" 2 "$(in_config "$(input Read "$CONFIG/.claude.json")")"
exactly "what it links into ~/.claude can be read through the link" "exit 0" "$(in_config "$(input Read "$CONFIG/CLAUDE.md")")"
exactly "and written, as Claude's tools write the developer's own CLAUDE.md" "exit 0" "$(in_config "$(input Edit "$CONFIG/CLAUDE.md")")"
exactly "and an agent in the agents folder it links" "exit 0" "$(in_config "$(input Write "$CONFIG/agents/reviewer.md")")"
exits "but not the IDE connection files its ide link leads to" 2 "$(in_config "$(input Read "$CONFIG/ide/7777.lock")")"
exits "nor the rest of ~/.claude" 2 "$(in_config "$(input Read "$FAKE_HOME/.claude/projects/p/s-1.jsonl")")"
exits "and its settings cannot be written where the configuration opens the home folder" 2 \
    "$(POLICY_SETTING="$HOME_POLICY" in_config "$(input Write "$CONFIG/settings.json")")"
exits "nor its record of trusted projects" 2 "$(POLICY_SETTING="$HOME_POLICY" in_config "$(input Write "$CONFIG/.claude.json")")"
out=$(CLAUDE_CONFIG_DIR="$APP/.claude-config" file_check "$(input Read "$APP/a")")
check "a configuration folder where commands may write is refused, since a command could have written its settings" "lies where sandboxed commands may write" "$out"
exits "with exit 2" 2 "$out"

out=$(file_check "$(input Write "")")
check "a call without an absolute path is refused" "not a plain absolute path" "$out"
exits "with exit 2" 2 "$out"
out=$(file_check "$(jq -cn --arg cwd "$APP" '{session_id: "s-1", cwd: $cwd, tool_name: "Write", tool_input: {}}')")
check "a call that names no file is refused" "names no file" "$out"
exits "with exit 2" 2 "$out"
exits "input that is not JSON is refused" 2 "$(file_check 'not json')"

mkdir -p "$WORK/broken-managed" && printf 'not json\n' > "$WORK/broken-managed/managed-settings.json"
out=$(POLICY_SETTING="$WORK/broken-managed/managed-settings.json" file_check "$(input Write "$APP/a")")
check "a settings file that cannot be read refuses every write" "is not valid JSON" "$out"
check "and every read" "is not valid JSON" "$(POLICY_SETTING="$WORK/broken-managed/managed-settings.json" file_check "$(input Read "$APP/a")")"
mkdir -p "$WORK/empty-managed"
out=$(POLICY_SETTING="$WORK/empty-managed/managed-settings.json" file_check "$(input Read "$APP/a")")
exactly "a configuration that closes no reads lets every read through, as the sandbox does" "exit 0" "$out"

# A project Claude Code trusts is open without a word in the configuration, and so are its worktrees,
# but not a folder that only a forged entry in the project's git folder calls one, nor the home
# folder when it is the project.
OWN="$FAKE_HOME/Sites/own"
git init -q "$OWN" && git -C "$OWN" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m x &&
    git -C "$OWN" worktree add -q --detach "$FAKE_HOME/Sites/own-wt" HEAD && mkdir -p "$OWN/.git/worktrees/forged" "$FAKE_HOME/Private" || exit 1
printf '%s\n' "$FAKE_HOME/Private/.git" >"$OWN/.git/worktrees/forged/gitdir"
exits "an untrusted project is closed where the configuration does not open it" 2 "$(file_check "$(input Write "$OWN/a" "$OWN")")"
jq -n --arg own "$(cd "$OWN" && pwd -P)" --arg wt "$(cd "$FAKE_HOME/Sites/own-wt" && pwd -P)" --arg home "$(cd "$FAKE_HOME" && pwd -P)" \
    '{projects: ([$own, $wt, $home] | map({(.): {hasTrustDialogAccepted: true}}) | add)}' >"$FAKE_HOME/.claude.json"
exactly "a trusted one is written" "exit 0" "$(file_check "$(input Write "$OWN/a" "$OWN")")"
exactly "and read, though the configuration closes the home folder" "exit 0" "$(file_check "$(input Read "$OWN/a" "$OWN")")"
exactly "and its worktree beside it" "exit 0" "$(file_check "$(input Write "$FAKE_HOME/Sites/own-wt/a" "$OWN")")"
exactly "and the main checkout from a session in the worktree" "exit 0" "$(file_check "$(input Write "$OWN/a" "$FAKE_HOME/Sites/own-wt")")"
exits "but not the settings there that switch the sandbox on for the worktree too" 2 "$(file_check "$(input Write "$OWN/.claude/settings.local.json" "$FAKE_HOME/Sites/own-wt")")"
exits "nor a folder only a forged worktree entry names" 2 "$(file_check "$(input Write "$FAKE_HOME/Private/a" "$OWN")")"
exits "nor the home folder, trusted as a project" 2 "$(file_check "$(input Write "$FAKE_HOME/Private/a" "$FAKE_HOME")")"
mkdir -p "$WORK/own-managed" && jq --arg f "$OWN/locked" '.sandbox.filesystem.denyWrite += [$f]' "$POLICY" >"$WORK/own-managed/managed-settings.json"
exits "and a denyWrite closes a folder of the project" 2 "$(POLICY_SETTING="$WORK/own-managed/managed-settings.json" file_check "$(input Write "$OWN/locked/a" "$OWN")")"
rm "$FAKE_HOME/.claude.json"

# The Seatbelt profiles the configuration names are closed to Claude's tools as its settings are, and
# one that is missing or is a link refuses every call rather than lose its rules.
mkdir -p "$WORK/profiles-managed" "$FAKE_HOME/Code/profiles" && printf '(allow ipc-sysv-sem)\n' > "$FAKE_HOME/Code/profiles/a.sb" || exit 1
jq --arg p "$FAKE_HOME/Code/profiles/a.sb" '.sandbox.seatbelt.profiles = [$p]' "$POLICY" > "$WORK/profiles-managed/managed-settings.json"
with_profile() { POLICY_SETTING="$WORK/profiles-managed/managed-settings.json" file_check "$1"; }
exits "a Seatbelt profile the configuration names cannot be written, though allowWrite opens its folder" 2 "$(with_profile "$(input Write "$FAKE_HOME/Code/profiles/a.sb")")"
exactly "while the rest of its folder can" "exit 0" "$(with_profile "$(input Write "$FAKE_HOME/Code/profiles/b.sb")")"
mv "$FAKE_HOME/Code/profiles/a.sb" "$FAKE_HOME/Code/profiles/aside.sb"
check "a profile that does not exist refuses every call" "the Seatbelt profile $FAKE_HOME/Code/profiles/a.sb does not exist" "$(with_profile "$(input Read "$APP/a")")"
ln -s "$FAKE_HOME/Code/profiles/aside.sb" "$FAKE_HOME/Code/profiles/a.sb"
check "and so does one that is a link" "the Seatbelt profile $FAKE_HOME/Code/profiles/a.sb is a link" "$(with_profile "$(input Read "$APP/a")")"
rm -r "$FAKE_HOME/Code/profiles"

# The project's own settings count once Claude Code's record trusts the project, and neither they
# nor the settings of the repository the hook runs in can be written by Claude's tools.
mkdir -p "$APP/.claude"
printf '{"sandbox": {"filesystem": {"allowWrite": ["../../Documents/by-project"]}}}\n' > "$APP/.claude/settings.json"
exits "the project's settings.json cannot be written" 2 "$(file_check "$(input Write "$APP/.claude/settings.json")")"
exits "nor its settings.local.json" 2 "$(file_check "$(input Edit "$APP/.claude/settings.local.json")")"
exactly "while the rest of its .claude can" "exit 0" "$(file_check "$(input Write "$APP/.claude/skills/x/SKILL.md")")"
exits "a project Claude Code does not trust adds nothing" 2 "$(file_check "$(input Write "$FAKE_HOME/Documents/by-project/a")")"
jq -n --arg app "$APP" '{projects: {($app): {hasTrustDialogAccepted: true}}}' > "$FAKE_HOME/.claude.json"
exactly "a trusted one's settings count, its relative paths from its root" "exit 0" "$(file_check "$(input Write "$FAKE_HOME/Documents/by-project/a")")"
printf '{"sandbox": {"filesystem": {"denyWrite": ["./locked"]}}}\n' > "$APP/.claude/settings.local.json"
exits "and so do its settings.local.json's" 2 "$(file_check "$(input Write "$APP/locked/a")")"
rm -f "$FAKE_HOME/.claude.json" "$APP/.claude/settings.json" "$APP/.claude/settings.local.json"

mkdir -p "$WORK/copy/bin" "$WORK/copy/lib"
cp "$ROOT/bin/claude-sandbox-file-check" "$WORK/copy/bin/"
cp "$ROOT/lib/helper-client.sh" "$WORK/copy/lib/"
printf 'process.exit(1);\n' > "$WORK/copy/lib/file-check.ts"
out=$(CHECK_SETTING="$WORK/copy/bin/claude-sandbox-file-check" file_check "$(input Read "$APP/a")")
check "a check that crashes refuses the call" "could not check" "$out"
exits "with exit 2, since Claude Code lets any other exit through" 2 "$out"

printf '%s passed, %s failed\n' "$PASS" "$FAIL"
((SKIP == 0)) || printf '%s skipped, which this machine cannot show\n' "$SKIP"
((FAIL == 0))

#!/usr/bin/env bash
# SessionStart hook: tells the model how Bash commands are sandboxed, and how a call leaves the
# sandbox. With Claude Code's own sandbox off, its system prompt says nothing about a sandbox, nor
# that dangerouslyDisableSandbox takes a call out of one, and a command that fails with
# "Operation not permitted" would read as a broken machine.
#
# Where commands may write, what is closed to reads and where the configuration comes from are read
# from the configuration itself, through lib/describe.ts, so the text follows the developer's
# settings. When they cannot be read, the text names the lists instead of their entries.
#
# It also puts the sandbox's bin folder on PATH, through CLAUDE_ENV_FILE, which Claude Code sources
# before every Bash call, so that the developer's `! nosandbox <command>` finds it wherever the
# sandbox is installed. The context names nosandbox only as advice for the developer, where it is
# on PATH: Claude's calls leave the sandbox through the flag, and a second way out of its own is
# one more to put in the wrong place.

root=$(cd "$(dirname "$0")/.." && pwd) || root=""
bin=${root:+$root/bin}
on_path=false
# shellcheck disable=SC2016  # $PATH is expanded when Claude Code sources the file
# A colon would split the folder into two PATH entries.
[[ -n $bin && $bin != *:* && -f $bin/nosandbox && -x $bin/nosandbox && -n ${CLAUDE_ENV_FILE-} ]] && printf 'export PATH=%q:"$PATH"\n' "$bin" 2> /dev/null >> "$CLAUDE_ENV_FILE" && on_path=true

# The configuration as the helper reads it. The node is the helper's, as the prefix finds it.
described=""
# shellcheck source=SCRIPTDIR/../lib/helper-client.sh disable=SC1091  # the client is checked on its own
if [[ -n $root ]] && . "$root/lib/helper-client.sh" 2> /dev/null; then
    { read -r _; read -r _; read -r node; read -r _; read -r _; } < <(helper_locations "$bin" /)
    described=$("$node" --disable-warning=ExperimentalWarning "$root/lib/describe.ts" 2> /dev/null) || described=""
fi
# list <field> <fallback> — the configuration's entries, separated by commas, or the fallback.
list() {
    local out
    out=$(jq -r --arg f "$1" '.[$f] | select(type == "array" and length > 0) | join(", ")' <<<"$described" 2> /dev/null)
    printf '%s' "${out:-$2}"
}
value() { jq -r --arg f "$1" '.[$f] // empty' <<<"$described" 2> /dev/null; }
closed=$(list denyRead "the folders the configuration's denyRead lists")
# The warnings, one to a line, for the model and for the developer.
warnings=$(jq -r '.warnings // [] | .[]' <<<"$described" 2> /dev/null)
writable=$(list allowWrite "the paths the configuration's allowWrite lists")
sources=$(list sources "")
profiles=$(list profiles "none")
project=$(value project)
problem=$(value problem)
config_dir=$(value configDir)
[[ -n $config_dir ]] || config_dir="Claude Code's configuration folder"
reading="Reading is closed under ${closed}, apart from what the configuration opens again. The credential files it names stay closed whatever else is opened."
# A configuration that can be used and has no denyRead closes no folder to reads.
[[ -n $described && -z $problem && -z $(list denyRead "") ]] && reading="Reading is open wherever this account can read, apart from the credential files the configuration names."
apple_events=$(value appleEvents)

context=$(cat <<EOF
Bash commands in this session run in claude-code-sandbox, a Seatbelt sandbox that takes the place of Claude Code's own: Claude Code's own sandbox is off.

- ${reading}
- Claude Code's own features work whatever the configuration closes: ${config_dir} stays readable, but for its login file, backups and IDE connection files, and its jobs folder, your scratchpad and the file a call records its working directory in stay writable. Claude's file tools may also write the plans, auto memory, CLAUDE.md, skills, agents and commands there.
- Writing is open in ${writable}, and in \$TMPDIR, wherever the session started. What the configuration closes stays closed, and so do the project's .claude/settings.json and .claude/settings.local.json and the Seatbelt profiles the configuration names: a git checkout, pull or rebase that would change one leaves it as it was and reports it as modified, so tell the developer rather than commit it. Below the folder a command starts in, sandbox-runtime keeps .git/hooks, .git/config, .gitmodules, .claude/commands and agents, .mcp.json, .idea, .vscode and the shell startup files closed unless the configuration's Seatbelt profiles open them. Seatbelt profiles in effect: ${profiles}.
- Network goes through a proxy that reaches only the domains the configuration lists. Names resolve for any domain, through macOS' resolver rather than the proxy, but a direct connection reaches only localhost, so a client that ignores HTTPS_PROXY reaches nothing else.
- A command that hits the sandbox fails with "Operation not permitted", or for the network with a refused connection or HTTP 403.
- To remove a worktree, \`cd\` out of it in a call of its own first. The sandbox refuses to remove the folder a call starts in, its \`.git\` and \`.claude\`, and every folder above it, and it is set before the command runs, so a \`cd\` at the start of the same command does not help: \`git worktree remove\` stops partway with "Operation not permitted".

When a command fails because of the sandbox and the task needs it, run it again with the Bash tool's \`dangerouslyDisableSandbox\` parameter set to true: the whole call then runs outside the sandbox, once the developer has approved it. Try a command in the sandbox first, also when a skill or a tool's own guide says to run it outside one from the start: those guides are written for other sandboxes. Do not use the parameter to reach credentials, production or another person's data that the task did not ask for. Never start a Bash call of your own with \`nosandbox\`: your calls leave the sandbox through the parameter.
EOF
)
# open goes through Launch Services, which allowAppleEvents opens.
if [[ $apple_events == true ]]; then
    context+=$'\n\n'"To open a folder in an app, use \`open -b <bundle id> <path>\`, such as \`open -b com.microsoft.VSCode <path>\` for VS Code. \`code <path>\` cannot reach a running VS Code from the sandbox: it exits 0 and opens nothing."
fi
if [[ -n $problem ]]; then
    # The refusal leads, ahead of what the sandbox would allow, since nothing runs until it is lifted.
    context="Bash commands in this session run in claude-code-sandbox, a Seatbelt sandbox that takes the place of Claude Code's own. The sandbox refuses every Bash command and Claude's file tools in this session, since its configuration for ${project} cannot be used: ${problem}. Tell the developer, who fixes it outside the sandbox: neither Claude nor a sandboxed command can write the files that configure it."$'\n\n'"${context#*$'\n\n'}"
elif [[ -n $sources ]]; then
    context+=$'\n\n'"The sandbox's configuration for ${project} comes from ${sources}, merged as Claude Code merges its settings. When the developer asks why something is closed, read those files rather than guess, and suggest the entry that would open it. Only the developer can change them: neither Claude's file tools nor a sandboxed command may write them."
fi

# The developer's own `!` commands carry no flag, so they leave the sandbox only through
# nosandbox, and only where the session's start put it on PATH. Claude Code's own system prompt
# would have Claude suggest a plain `! <command>`, which runs in the sandbox.
if $on_path; then
    context+=$'\n\n'$(cat <<'EOF'
The developer's own `!` commands run in the sandbox too. When the developer has to run something outside it themselves, such as an interactive login, suggest `! nosandbox <command>`, for example `! nosandbox gh auth login`: a `!` command is not put to a permission check, so it runs without a prompt.
EOF
)
else
    context+=$'\n\n'"The developer's own \`!\` commands run in the sandbox too, and this session's start could not give them a way out of it. When the developer has to run something outside the sandbox themselves, such as an interactive login, ask them to run it in a terminal of their own."
fi
# Warnings do not stop the sandbox. The developer sees them as the session starts, and so does the model.
message=""
if [[ -n $warnings ]]; then
    context+=$'\n\n'"The developer has been warned about the sandbox's configuration for ${project}:"
    while IFS= read -r warning; do
        context+=$'\n'"- ${warning}."
        message+="${message:+ }${warning^}."
    done <<<"$warnings"
    message="claude-code-sandbox: ${message}"
fi
# A newer release is the developer's business alone.
update=$(value update)
[[ -n $update ]] && message+="${message:+ }${update}."
jq -n --arg context "$context" --arg message "$message" \
    '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}} + (if $message == "" then {} else {systemMessage: $message} end)'

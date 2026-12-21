#!/usr/bin/env bash
# SessionStart hook: tells the model how Bash commands are sandboxed, and how a call leaves the
# sandbox. With Claude Code's own sandbox off, its system prompt says nothing about a sandbox, nor
# that dangerouslyDisableSandbox takes a call out of one, and a command that fails with
# "Operation not permitted" would read as a broken machine.
#
# Where commands may write, what is closed to reads and where the policy is come from the policy
# itself, through lib/describe.ts, so the text follows a policy the developer added to or replaced.
# When that cannot be read, the text names the policy's lists instead of their entries.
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

# The policy as the helper reads it. The node is the helper's, as the prefix finds it.
described=""
# shellcheck source=SCRIPTDIR/../lib/helper-client.sh disable=SC1091  # the client is checked on its own
if [[ -n $root ]] && . "$root/lib/helper-client.sh" 2> /dev/null; then
    { read -r _; read -r _; read -r node; read -r _; } < <(helper_locations "$bin")
    described=$("$node" --disable-warning=ExperimentalWarning "$root/lib/describe.ts" 2> /dev/null) || described=""
fi
# list <field> <fallback> — the policy's entries, separated by commas, or the fallback.
list() {
    local out
    out=$(jq -r --arg f "$1" '.[$f] | select(type == "array" and length > 0) | join(", ")' <<<"$described" 2> /dev/null)
    printf '%s' "${out:-$2}"
}
closed=$(list denyRead "the folders the policy's denyRead lists")
writable=$(list allowWrite "the paths the policy's allowWrite lists")
policy=$(jq -r '.policy // empty' <<<"$described" 2> /dev/null)
settings=$(jq -r '.settings // empty' <<<"$described" 2> /dev/null)
jobs=$(jq -r '.jobs // empty' <<<"$described" 2> /dev/null)
closed_default=$(jq -r '.closedDefault // empty' <<<"$described" 2> /dev/null)
[[ -n $jobs ]] || jobs="the jobs folder of Claude Code's configuration folder"

context=$(cat <<EOF
Bash commands in this session run in claude-code-sandbox, a Seatbelt sandbox that takes the place of Claude Code's own: Claude Code's own sandbox is off.

- Reading is closed under ${closed}, apart from what the sandbox's policy opens again: the folders code lives in, the tool caches and the configuration files tools need. Credentials such as ~/.aws, ~/.config/gcloud and ~/.kube stay closed.
- Writing is open in ${writable}, all of .claude, .mcp.json and .git/hooks included, and in \$TMPDIR and ${jobs}, wherever the session started. What the sandbox's policy closes stays closed, such as ~/.gitconfig and ~/.ssh.
- Network goes through a proxy that reaches only the domains the sandbox's policy lists. Names resolve for any domain, through macOS' resolver rather than the proxy, but a direct connection reaches only localhost, so a client that ignores HTTPS_PROXY reaches nothing else.
- A command that hits the sandbox fails with "Operation not permitted", or for the network with a refused connection or HTTP 403.
- To open a folder in an app, use \`open -b <bundle id> <path>\`, such as \`open -b com.microsoft.VSCode <path>\` for VS Code. \`code <path>\` cannot reach a running VS Code from the sandbox: it exits 0 and opens nothing.
- To remove a worktree, \`cd\` out of it in a call of its own first. The sandbox refuses to remove the folder a call starts in, its \`.git\` and \`.claude\`, and every folder above it, and it is set before the command runs, so a \`cd\` at the start of the same command does not help: \`git worktree remove\` stops partway with "Operation not permitted".

When a command fails because of the sandbox and the task needs it, run it again with the Bash tool's \`dangerouslyDisableSandbox\` parameter set to true: the whole call then runs outside the sandbox, once the developer has approved it. Try a command in the sandbox first, also when a skill or a tool's own guide says to run it outside one from the start: those guides are written for other sandboxes. Do not use the parameter to reach credentials, production or another person's data that the task did not ask for. Never start a Bash call of your own with \`nosandbox\`: your calls leave the sandbox through the parameter.
EOF
)
if [[ -n $closed_default ]]; then
    context+=$'\n\n'"This session runs under its own Claude Code configuration folder, and ${closed_default}, the default one, belongs to another account: it stays closed to reads, apart from what this session's folder links into it, such as shared skills."
fi
if [[ -n $policy ]]; then
    context+=$'\n\n'"The sandbox's policy is ${policy}, with the developer's own additions in ${settings}. When the developer asks why something is closed, read it there rather than guess, and suggest the entry that would open it in ${settings}, which only the developer can change."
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
jq -n --arg context "$context" '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $context}}'

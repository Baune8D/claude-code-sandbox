// The presets a configuration names in sandbox.seatbelt.presets: what this sandbox can open beyond
// sandbox-runtime, each measured against a tool that needed it. None is on unless a settings layer
// names it. A preset is Seatbelt rules appended to the profile, Mach services added to
// allowMachLookup, sandbox-runtime's allowGitConfig, or paths below the folder a call starts in that
// sandbox-runtime closes of its own and the preset opens again there, when allowWrite opens the
// folder.

export interface Preset {
  // Seatbelt rules, appended after sandbox-runtime's profile.
  rules?: string;
  // Mach services the preset's tools look up, added to allowMachLookup.
  machLookup?: readonly string[];
  // sandbox-runtime's own switch for .git/config.
  allowGitConfig?: boolean;
  // Regexes on the path below the folder a call starts in, which the preset opens for writing there.
  checkout?: readonly string[];
  // Names the folder a call starts in may create there, which sandbox-runtime keeps from being made.
  create?: readonly string[];
}

export const PRESETS: Readonly<Record<string, Preset>> = {
  // System V semaphores. lmdb's macOS build locks with them, and Angular's build cache uses lmdb.
  'sysv-semaphores': { rules: '(allow ipc-sysv-sem)' },

  // Every sysctl read. The sysctl command's own name lookup needs more than the value asked for, and
  // JetBrains' inspectcode reads vm.swapusage before it starts MSBuild.
  'sysctl-read': { rules: '(allow sysctl-read)' },

  // The signals that stop a process or check that it is there, 0, HUP, INT, KILL and TERM, to every
  // process the user may signal, so that a command can stop a dev server an earlier call started:
  // sandbox-runtime allows signals only within one call's sandbox. Every other signal still reaches
  // only the call's own processes, the ones that make a process take code from outside among them:
  // SIGUSR1 opens a Node.js process's inspector, and SIGQUIT, after a trigger file, a JVM's attach
  // socket.
  'process-signals': {
    rules: '(allow signal (signal-number 0) (signal-number 1) (signal-number 2) (signal-number 9) (signal-number 15))',
  },

  // ps is setuid root, and macOS runs no setuid program inside a sandbox, so /bin/ps starts outside
  // it. It lives on the sealed system volume and only prints: the arguments and environment of the
  // user's processes, which a command reads through the kern.procargs2 sysctl anyway.
  ps: { rules: '(allow process-exec (literal "/bin/ps") (with no-sandbox))' },

  // The listings of the home folder and of ~/Library/Application Support, not what is in them. .NET
  // takes UserProfile and LocalApplicationData to be empty unless access() finds those folders
  // readable: `dotnet run <file>.cs` and NUKE builds then stop. A static rule cannot name the user, so
  // each matches its folder for every user, as far as Unix permissions allow, and vnode-type keeps the
  // home one to folders, so a file directly under /Users stays closed.
  dotnet: {
    rules: [
      '(allow file-read-data (regex #"^/Users/[^/]+/Library/Application Support$"))',
      '(allow file-read-data (require-all (regex #"^/Users/[^/]+$") (vnode-type DIRECTORY)))',
    ].join('\n'),
  },

  // Mach services that Chromium, Electron, Chrome and Chrome for Testing register for their own child
  // processes, which their helpers look up, and the socket that keeps one Chrome per profile, in
  // macOS's per-user temp folder whatever TMPDIR says. Playwright and Cypress need them to start a
  // browser, which also needs --no-sandbox, since macOS does not let a sandbox start inside another:
  // Playwright passes it itself.
  chromium: {
    rules: [
      '(allow mach-register (global-name-prefix "com.electron.") (global-name-prefix "org.chromium."))',
      '(allow mach-register (global-name-prefix "com.google.Chrome.MachPortRendezvousServer."))',
      '(allow mach-register (global-name-prefix "com.google.chrome.for.testing.MachPortRendezvousServer."))',
      '(allow network-bind (local unix-socket (regex #"^/private/var/folders/[^/]+/[^/]+/T/com\\.google\\.Chrome\\.[^/]+/SingletonSocket$")))',
    ].join('\n'),
    machLookup: [
      'com.apple.windowserver.active',
      'com.electron.cypress.MachPortRendezvousServer.*',
      'com.google.Chrome.MachPortRendezvousServer.*',
      'com.google.chrome.for.testing.MachPortRendezvousServer.*',
      'org.chromium.Chromium.MachPortRendezvousServer.*',
    ],
  },

  // What git needs in a checkout: .git/config, which git writes for `push -u`, a branch's upstream
  // and remotes, through sandbox-runtime's own switch; .git/hooks, without which git init and git
  // clone stop at copying git's sample hooks; .gitmodules, without which a clone of a repository with
  // submodules stops at checking it out; and making .git, for git init. A hook runs outside the
  // sandbox at the next git command.
  git: {
    allowGitConfig: true,
    checkout: [String.raw`/\.git/hooks(/.*)?$`, String.raw`/\.gitmodules$`],
    create: ['.git'],
  },

  // JetBrains' and VS Code's project folders, which sandbox-runtime closes in a checkout and which
  // IDE-generated and tracked files live in.
  'ide-folders': { checkout: [String.raw`/\.idea(/.*)?$`, String.raw`/\.vscode(/.*)?$`] },

  // Claude Code's project commands and agents and .mcp.json, which sandbox-runtime closes in a
  // checkout, and making .claude. The project's settings files stay closed whatever is opened.
  'claude-folders': { checkout: [String.raw`/\.claude/(commands|agents)(/.*)?$`, String.raw`/\.mcp\.json$`], create: ['.claude'] },
};

export const PRESET_NAMES: readonly string[] = Object.keys(PRESETS);

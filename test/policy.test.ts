// node --test test/policy.test.ts

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  OPENED_IN_CHECKOUTS,
  WRITE_OPERATIONS,
  buildConfig,
  configDirOf,
  configDirProblem,
  denyFilter,
  exclusionPatterns,
  expandHome,
  extraRules,
  forConfigDir,
  injectRules,
  policyProblem,
  projectSettingsFiles,
  readRefusal,
  ruleTargets,
  searchRefusal,
  socketProblem,
  withDeveloperSettings,
  writeRefusal,
} from '../lib/policy.ts';
import type { SandboxSettings } from '../lib/policy.ts';

const HOME = '/Users/dev';
// What every configuration adds to the credential files for the default configuration folder.
const CLAUDE_DENIES = [
  { mode: 'deny' as const, path: `${HOME}/.claude/.claude.json` },
  { mode: 'deny' as const, path: `${HOME}/.claude/backups` },
];

const POLICY = {
  permissions: {
    deny: [
      'Bash(git config*)',
      'Edit(//**/.claude/settings.local.json)',
      'Edit(~/.npmrc)',
      'Edit(~/.ssh/**)',
      'Read(~/.aws/**)',
      'Read(~/.claude.json)',
    ],
  },
  sandbox: {
    allowAppleEvents: true,
    enableWeakerNetworkIsolation: true,
    credentials: { envVars: [{ mode: 'deny', name: 'GH_TOKEN' }], files: [{ mode: 'deny', path: '~/.aws' }] },
    excludedCommands: ['git rebase *'],
    filesystem: {
      allowRead: ['~/Code', '~/.claude'],
      allowWrite: ['/tmp', '~/.npm', '~/Code'],
      denyRead: ['/Users', '/Volumes'],
      denyWrite: ['~/.gradle/gradle.properties'],
    },
    network: {
      allowLocalBinding: true,
      allowMachLookup: ['com.apple.FSEvents'],
      allowUnixSockets: ['/private/tmp'],
      allowedDomains: ['github.com'],
      deniedDomains: ['sqladmin.googleapis.com'],
    },
  },
} satisfies SandboxSettings;

// A path list entry is a string or { path, literal }; the tests compare the paths.
const paths = (entries: readonly (string | { path: string })[] = []) => entries.map(e => (typeof e === 'string' ? e : e.path));

const build = (policy = POLICY, cwd = `${HOME}/Code/repo/sub`) => buildConfig(policy, { cwd, home: HOME });

describe('expandHome', () => {
  it('expands a leading ~ and nothing else', () => {
    assert.equal(expandHome('~/x', HOME), `${HOME}/x`);
    assert.equal(expandHome('~', HOME), HOME);
    assert.equal(expandHome('/a/~/b', HOME), '/a/~/b');
    assert.equal(expandHome('~other/x', HOME), '~other/x');
  });

  it('inserts the home folder literally, $ and all', () => {
    assert.equal(expandHome('~/x', '/Users/a$&b'), '/Users/a$&b/x');
  });
});

describe('ruleTargets', () => {
  it("gives the paths one tool's rules name, without a trailing /**", () => {
    assert.deepEqual(ruleTargets(POLICY.permissions.deny, 'Read'), ['~/.aws', '~/.claude.json']);
  });

  it('reads a // rule from the filesystem root', () => {
    assert.deepEqual(ruleTargets(POLICY.permissions.deny, 'Edit'), ['/**/.claude/settings.local.json', '~/.npmrc', '~/.ssh']);
  });

  it('ignores other tools and rules that are not of the form Tool(…)', () => {
    assert.deepEqual(ruleTargets(['Bash(rm *)', 'Readme(x)', 'Read(x', 'Read'], 'Read'), []);
  });
});

describe('buildConfig', () => {
  it('takes the network settings from the policy', () => {
    assert.deepEqual(build().config.network, POLICY.sandbox.network);
  });

  it('denies each port of deniedLocalPorts to the proxy in every spelling of loopback, after the policy\'s own denies', () => {
    const policy = { ...POLICY, sandbox: { ...POLICY.sandbox, network: { ...POLICY.sandbox.network, deniedLocalPorts: [15001, 15003] } } };
    const built = build(policy);
    assert.deepEqual(built.config.network.deniedDomains, [
      'sqladmin.googleapis.com',
      'localhost:15001',
      '127.0.0.1:15001',
      '[::1]:15001',
      '0.0.0.0:15001',
      '[::]:15001',
      'localhost:15003',
      '127.0.0.1:15003',
      '[::1]:15003',
      '0.0.0.0:15003',
      '[::]:15003',
    ]);
    assert.deepEqual(built.closedPorts, [15001, 15003]);
    assert.equal('deniedLocalPorts' in built.config.network, false, "sandbox-runtime gets only keys of its own");
  });

  it('adds the Read denies to the read denies', () => {
    assert.deepEqual(build().config.filesystem.denyRead, ['/Users', '/Volumes', '~/.aws', '~/.claude.json']);
  });

  it('keeps the read allowances as they are, and opens the configuration folder after them', () => {
    assert.deepEqual(build().config.filesystem.allowRead, ['~/Code', '~/.claude', { path: `${HOME}/.claude`, literal: true }]);
  });

  it('writes in what allowWrite names and ~/.claude/jobs, and not in the folder a call starts in', () => {
    assert.deepEqual(paths(build().config.filesystem.allowWrite), ['/tmp', '~/.npm', '~/Code', `${HOME}/.claude/jobs`]);
    assert.deepEqual(paths(build(POLICY, `${HOME}/.claude/plans`).config.filesystem.allowWrite), ['/tmp', '~/.npm', '~/Code', `${HOME}/.claude/jobs`]);
  });

  it('names the folders it adds as literal paths, and leaves the policy\'s own as written', () => {
    const allowWrite = buildConfig(POLICY, { cwd: '/tmp/x', home: HOME, tmpDir: '/private/tmp/cc-sandbox-501' }).config.filesystem.allowWrite;
    assert.deepEqual(allowWrite.slice(0, 3), ['/tmp', '~/.npm', '~/Code']);
    assert.deepEqual(allowWrite.slice(3), [
      { path: `${HOME}/.claude/jobs`, literal: true },
      { path: '/private/tmp/cc-sandbox-501', literal: true },
    ]);
  });

  it('opens what sandbox-runtime closes below the folder a call starts in, when allowWrite opens it', () => {
    assert.deepEqual(build().openRoots, [`${HOME}/Code/repo/sub`]);
    assert.deepEqual(build(POLICY, `${HOME}/Code`).openRoots, [`${HOME}/Code`]);
  });

  it('opens nothing in a folder allowRead opens and allowWrite does not, nor in one neither opens', () => {
    assert.deepEqual(build(POLICY, `${HOME}/.claude/plans`).openRoots, []);
    assert.deepEqual(build(POLICY, `${HOME}/Downloads`).openRoots, []);
    assert.deepEqual(build(POLICY, `${HOME}/Codex`).openRoots, []);
  });

  it('counts ~/.claude/jobs and the TMPDIR as writable', () => {
    const tmpDir = '/private/tmp/cc-sandbox-501';
    assert.deepEqual(buildConfig(POLICY, { cwd: `${HOME}/.claude/jobs/j1`, home: HOME }).openRoots, [`${HOME}/.claude/jobs/j1`]);
    assert.deepEqual(buildConfig(POLICY, { cwd: `${tmpDir}/x`, home: HOME, tmpDir }).openRoots, [`${tmpDir}/x`]);
  });

  it('resolves links when it decides whether the folder can be written', () => {
    const real = (p: string) => p.replace(/^\/tmp(?=\/|$)/, '/private/tmp');
    assert.deepEqual(buildConfig(POLICY, { cwd: '/private/tmp/x', home: HOME }).openRoots, []);
    assert.deepEqual(buildConfig(POLICY, { cwd: '/private/tmp/x', home: HOME, real }).openRoots, ['/private/tmp/x']);
  });

  it('lets no pattern in allowWrite open the folder a call starts in', () => {
    const policy = { ...POLICY, sandbox: { ...POLICY.sandbox, filesystem: { ...POLICY.sandbox.filesystem, allowWrite: ['~/Library/Keychains/login.keychain-db.sb-*'] } } };
    assert.deepEqual(build(policy, `${HOME}/Library/Keychains/login.keychain-db.sb-x`).openRoots, []);
  });

  it('closes the managed and Edit denies', () => {
    const denyWrite = paths(build().config.filesystem.denyWrite);
    for (const p of ['~/.gradle/gradle.properties', '/**/.claude/settings.local.json', '~/.npmrc', '~/.ssh']) assert.ok(denyWrite.includes(p), p);
  });

  it('closes nothing below the folder a call starts in of its own', () => {
    const { config, openRoots } = build();
    const own = paths(config.filesystem.denyWrite).filter(p => openRoots.some(root => p === root || p.startsWith(`${root}/`)));
    assert.deepEqual(own, []);
  });

  it("lets git write its configuration, through sandbox-runtime's own switch", () => {
    assert.equal(build().config.filesystem.allowGitConfig, true);
  });

  it('keeps no git file closed of its own', () => {
    assert.ok(paths(build().config.filesystem.denyWrite).every(p => !/\/\.git(\/|$)/.test(p)));
  });

  it('passes the credential denies, trustd and Apple Events on', () => {
    const { config } = build();
    assert.deepEqual(config.credentials, { ...POLICY.sandbox.credentials, files: [...POLICY.sandbox.credentials.files, ...CLAUDE_DENIES] });
    assert.equal(config.enableWeakerNetworkIsolation, true);
    assert.equal(config.allowAppleEvents, true);
  });

  it('closes a masked credential variable or file as a deny, keeping the rest of the credentials', () => {
    const credentials = {
      envVars: [
        { mode: 'mask' as const, name: 'NPM_TOKEN' },
        { mode: 'deny' as const, name: 'GH_TOKEN' },
      ],
      files: [{ mode: 'mask' as const, path: '~/.aws' }],
    };
    const { config } = buildConfig({ sandbox: { credentials } }, { cwd: '/tmp/x', home: HOME });
    assert.deepEqual(config.credentials, {
      envVars: [
        { mode: 'deny', name: 'NPM_TOKEN' },
        { mode: 'deny', name: 'GH_TOKEN' },
      ],
      files: [{ mode: 'deny', path: '~/.aws' }, ...CLAUDE_DENIES],
    });
  });

  it('works with no managed lists at all, writing only in ~/.claude/jobs', () => {
    const { config, openRoots } = buildConfig({}, { cwd: '/tmp/x', home: HOME });
    assert.deepEqual(openRoots, []);
    assert.deepEqual(config.network.allowedDomains, []);
    assert.deepEqual(config.filesystem.denyRead, []);
    assert.deepEqual(paths(config.filesystem.allowWrite), [`${HOME}/.claude/jobs`]);
    assert.deepEqual(config.credentials, { files: CLAUDE_DENIES });
    assert.equal(config.allowAppleEvents, undefined);
  });
});

describe('the Claude Code configuration folder', () => {
  const dir = `${HOME}/.claude-personal`;
  const built = (policy: SandboxSettings = POLICY) => buildConfig(policy, { cwd: '/var/empty', home: HOME, configDir: dir });

  it('is opened for reading, with its login file and backups closed as credential files', () => {
    const { config } = built();
    assert.deepEqual(config.filesystem.allowRead?.at(-1), { path: dir, literal: true });
    assert.deepEqual(config.credentials?.files?.slice(-2), [
      { mode: 'deny', path: `${dir}/.claude.json` },
      { mode: 'deny', path: `${dir}/backups` },
    ]);
  });

  it('keeps its settings, remote settings, login file and plugins closed to writes', () => {
    const denied = built().config.filesystem.denyWrite;
    for (const name of ['settings.json', 'remote-settings.json', '.claude.json', 'plugins']) {
      assert.ok(
        denied.some(entry => typeof entry !== 'string' && entry.path === `${dir}/${name}`),
        name,
      );
    }
  });

  it('gives commands its jobs folder to write, and not that of ~/.claude', () => {
    const written = paths(built().config.filesystem.allowWrite);
    assert.ok(written.includes(`${dir}/jobs`));
    assert.equal(written.includes(`${HOME}/.claude/jobs`), false);
  });

  it('is CLAUDE_CONFIG_DIR without a trailing slash, or ~/.claude when that is unset or empty', () => {
    assert.equal(configDirOf(undefined, HOME), `${HOME}/.claude`);
    assert.equal(configDirOf('', HOME), `${HOME}/.claude`);
    assert.equal(configDirOf(`${dir}/`, HOME), dir);
    assert.equal(configDirOf(dir, HOME), dir);
  });

  it('is where a relative path in the developer settings starts from', () => {
    const merged = withDeveloperSettings(POLICY, { sandbox: { filesystem: { allowRead: ['notes'] } } }, HOME, dir);
    assert.equal(merged.sandbox?.filesystem?.allowRead?.at(-1), `${dir}/notes`);
  });

  describe("and ~/.claude, the default folder, another account's", () => {
    const check = { home: HOME, resolve: (p: string) => p, resolveTarget: (p: string) => p };
    const linked = [`${HOME}/.claude/skills/shared`, `${HOME}/.claude/CLAUDE.md`];
    // As the helper builds it: the policy moved to the folder, and what the folder links into ~/.claude.
    const under = () => buildConfig(forConfigDir(POLICY, dir, HOME), { cwd: '/var/empty', home: HOME, configDir: dir, linked });

    it('is closed to reads under another folder, as a denyRead entry that an allowRead inside it opens again', () => {
      assert.deepEqual(under().config.filesystem.denyRead.at(-1), { path: `${HOME}/.claude`, literal: true });
      assert.notEqual(readRefusal(under(), `${HOME}/.claude/projects/p/s.jsonl`, check), null);
      assert.notEqual(readRefusal(under(), `${HOME}/.claude/settings.json`, check), null);
    });

    it('keeps open what the folder links into it, and the folder itself', () => {
      assert.equal(readRefusal(under(), `${HOME}/.claude/skills/shared/SKILL.md`, check), null);
      assert.equal(readRefusal(under(), `${HOME}/.claude/CLAUDE.md`, check), null);
      assert.notEqual(readRefusal(under(), `${HOME}/.claude/skills/other/SKILL.md`, check), null);
      assert.equal(readRefusal(under(), `${dir}/history.jsonl`, check), null);
    });

    it("is left as the policy has it when it is the session's folder", () => {
      const own = buildConfig(POLICY, { cwd: '/var/empty', home: HOME });
      assert.equal(own.config.filesystem.denyRead.some(entry => typeof entry !== 'string' && entry.path === `${HOME}/.claude`), false);
      assert.equal(readRefusal(own, `${HOME}/.claude/projects/p/s.jsonl`, check), null);
    });
  });

  describe('forConfigDir', () => {
    const policy: SandboxSettings = {
      sandbox: {
        credentials: { files: [{ mode: 'deny', path: '~/.claude/ide' }, { mode: 'deny', path: '~/.claude.json' }] },
        filesystem: {
          allowRead: ['~/.claude', '~/Code', '~/.claude-other'],
          denyRead: ['/Users', `${HOME}/.claude/daemon`],
          denyWrite: ['~/.claude/settings.json'],
        },
      },
    };

    it("moves what the policy says of ~/.claude to the session's folder", () => {
      const moved = forConfigDir(policy, dir, HOME);
      const fs = moved.sandbox?.filesystem ?? {};
      const files = moved.sandbox?.credentials?.files;
      assert.deepEqual(fs.allowRead, [dir, '~/Code', '~/.claude-other']);
      assert.deepEqual(fs.denyRead, ['/Users', `${dir}/daemon`]);
      assert.deepEqual(fs.denyWrite, [`${dir}/settings.json`]);
      assert.deepEqual(files, [{ mode: 'deny', path: `${dir}/ide` }, { mode: 'deny', path: '~/.claude.json' }]);
    });

    it('leaves the policy as it is for ~/.claude, and the policy it was given untouched', () => {
      assert.equal(forConfigDir(policy, `${HOME}/.claude`, HOME), policy);
      forConfigDir(policy, dir, HOME);
      assert.deepEqual(policy.sandbox?.filesystem?.allowRead, ['~/.claude', '~/Code', '~/.claude-other']);
    });
  });

  describe('configDirProblem', () => {
    const check = { home: HOME, resolve: (p: string) => p, resolveTarget: (p: string) => p };

    it('accepts ~/.claude and a folder of its own beside it', () => {
      assert.equal(configDirProblem(POLICY, `${HOME}/.claude`, check), null);
      assert.equal(configDirProblem(POLICY, dir, check), null);
    });

    it('refuses a folder where sandboxed commands may write, whose settings.json one could have written', () => {
      assert.match(configDirProblem(POLICY, `${HOME}/Code/repo/.claude-config`, check) ?? '', /lies where sandboxed commands may write/);
      assert.notEqual(configDirProblem(POLICY, `${HOME}/.claude/jobs/x`, check), null);
    });

    it('refuses a relative folder', () => {
      assert.match(configDirProblem(POLICY, '.claude-x', check) ?? '', /not an absolute path/);
    });
  });
});

describe('the helper folder', () => {
  it('is denied for writing after everything else', () => {
    const { denyWrite } = buildConfig(POLICY, { cwd: HOME, home: HOME, helperFolder: `${HOME}/.cache/claude-sandbox` }).config.filesystem;
    assert.deepEqual(denyWrite.at(-1), { path: `${HOME}/.cache/claude-sandbox`, literal: true });
  });

  it('is the only write deny of its own: the rest comes from the policy', () => {
    const { denyWrite } = buildConfig(POLICY, { cwd: HOME, home: HOME, helperFolder: `${HOME}/.cache/claude-sandbox` }).config.filesystem;
    assert.deepEqual(denyWrite.slice(0, -1), build().config.filesystem.denyWrite);
  });
});

describe('the protected paths', () => {
  // As the helper and the file check pass them: the user's policy folder and the installed copy.
  const protect = [`${HOME}/.config/claude-code-sandbox`, `${HOME}/.local/share/claude-code-sandbox`];
  const policy: SandboxSettings = { ...POLICY, sandbox: { ...POLICY.sandbox, filesystem: { ...POLICY.sandbox.filesystem, allowWrite: ['~/.config', '~/.local'] } } };
  const built = () => buildConfig(policy, { cwd: '/var/empty', home: HOME, helperFolder: `${HOME}/.cache/claude-sandbox`, protect });

  it('are denied for writing as written, after the helper folder', () => {
    const { denyWrite } = built().config.filesystem;
    assert.deepEqual(denyWrite.slice(-2), protect.map(path => ({ path, literal: true })));
  });

  it('stay closed to the file tools where the policy opens the folder they are in', () => {
    const check = { home: HOME, resolve: (p: string) => p, resolveTarget: (p: string) => p };
    assert.equal(writeRefusal(built(), `${HOME}/.config/other/x`, check), null);
    assert.notEqual(writeRefusal(built(), `${HOME}/.config/claude-code-sandbox/policy.json`, check), null);
    assert.notEqual(writeRefusal(built(), `${HOME}/.local/share/claude-code-sandbox/policy/settings.json`, check), null);
  });

  it('can be read, though they lie in a folder denyRead closes', () => {
    const check = { home: HOME, resolve: (p: string) => p, resolveTarget: (p: string) => p };
    assert.ok(POLICY.sandbox.filesystem.denyRead.includes('/Users'));
    assert.equal(readRefusal(built(), `${HOME}/.local/share/claude-code-sandbox/policy/settings.json`, check), null);
    assert.equal(readRefusal(built(), `${HOME}/.local/share/claude-code-sandbox/bin/nosandbox`, check), null);
    assert.equal(readRefusal(built(), `${HOME}/.config/claude-code-sandbox/policy.json`, check), null);
    assert.notEqual(readRefusal(built(), `${HOME}/.local/share/other/x`, check), null);
  });

  it('are none unless given', () => {
    const plain = buildConfig(policy, { cwd: '/var/empty', home: HOME }).config.filesystem;
    assert.deepEqual(plain.denyWrite, build().config.filesystem.denyWrite);
    assert.deepEqual(plain.allowRead, build().config.filesystem.allowRead);
  });
});

describe('the temporary folder', () => {
  it('is writable whatever the policy opens', () => {
    const { allowWrite } = buildConfig({}, { cwd: '/tmp/x', home: HOME, tmpDir: '/private/tmp/cc-sandbox-501' }).config.filesystem;
    assert.deepEqual(allowWrite.at(-1), { path: '/private/tmp/cc-sandbox-501', literal: true });
  });
});

describe('writeRefusal', () => {
  const same = (p: string) => p;
  const withFilesystem = (filesystem: Partial<NonNullable<NonNullable<SandboxSettings['sandbox']>['filesystem']>>): SandboxSettings => ({
    ...POLICY,
    sandbox: { ...POLICY.sandbox, filesystem: { ...POLICY.sandbox.filesystem, ...filesystem } },
  });
  interface Check {
    policy?: SandboxSettings;
    resolve?: (p: string) => string;
    ownFolders?: string[];
  }
  // As the file check builds it: for a folder no one can write, without the helper's TMPDIR.
  const refusal = (path: string, { policy = POLICY, resolve = same, ownFolders = [] }: Check = {}) =>
    writeRefusal(buildConfig(policy, { cwd: '/var/empty', home: HOME, helperFolder: `${HOME}/.cache/claude-sandbox` }), path, {
      home: HOME,
      resolve,
      resolveTarget: resolve,
      ownFolders,
    });

  it('lets the file tools write anywhere in the folders code lives in, in folders that do not exist yet as well', () => {
    assert.equal(refusal(`${HOME}/Code/repo/a.txt`), null);
    assert.equal(refusal(`${HOME}/Code/repo/new/deeper/b.txt`), null);
    assert.equal(refusal(`${HOME}/Code/app/.claude/worktrees/x/README.md`), null);
    assert.equal(refusal(`${HOME}/Code/repo/.git/worktrees/x/HEAD`), null);
  });

  it('lets them write where the policy opens a path, and where a glob matches exactly, as sandbox-runtime does', () => {
    const policy = withFilesystem({ allowWrite: ['/tmp', '~/.npm', '~/.cache/tool-*'] });
    assert.equal(refusal(`${HOME}/.npm/_logs/x.log`, { policy }), null);
    assert.equal(refusal(`${HOME}/.cache/tool-a`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/.cache/tool-a/x`, { policy }), null);
  });

  it("lets them write in the policy's temporary folder and in a background session's job folder", () => {
    assert.equal(refusal('/tmp/x'), null);
    assert.equal(refusal(`${HOME}/.claude/jobs/abc/tmp/x`), null);
  });

  it('refuses a path outside everything a command may write, and names it', () => {
    const reason = refusal(`${HOME}/.zshrc`);
    assert.ok(reason?.includes(`${HOME}/.zshrc`), reason ?? 'no refusal');
    assert.notEqual(refusal(`${HOME}/Documents/notes.md`), null);
  });

  it('does not take a sibling with a common prefix for the folder itself', () => {
    assert.notEqual(refusal(`${HOME}/Codex/x`), null);
    assert.notEqual(refusal(`${HOME}/.npmx/x`), null);
    assert.notEqual(refusal(`${HOME}/.cache/toolx`, { policy: withFilesystem({ allowWrite: ['~/.cache/tool-*'] }) }), null);
  });

  it('refuses what a deny closes inside an open folder: a path, a glob and an Edit rule', () => {
    const policy = withFilesystem({ allowWrite: ['~/.gradle', '~/.cache/x', '~/Code'], denyWrite: ['~/.gradle/gradle.properties', '~/Code/app/.git/hooks', '~/.cache/x/*/secret'] });
    assert.notEqual(refusal(`${HOME}/.gradle/gradle.properties`, { policy }), null);
    assert.equal(refusal(`${HOME}/.gradle/caches/x`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/Code/app/.git/hooks/pre-commit`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/.cache/x/a/secret`, { policy }), null);
    assert.equal(refusal(`${HOME}/.cache/x/a/public`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/Code/repo/.claude/settings.local.json`), null);
  });

  it('names the deny that closes the path', () => {
    const reason = refusal(`${HOME}/.gradle/gradle.properties`, { policy: withFilesystem({ allowWrite: ['~/.gradle'], denyWrite: ['~/.gradle/gradle.properties'] }) });
    assert.ok(reason?.includes('~/.gradle/gradle.properties'), reason ?? 'no refusal');
  });

  it('refuses the helper folder, even where the policy opens the rest of the home folder', () => {
    const policy = withFilesystem({ allowWrite: ['~'] });
    assert.equal(refusal(`${HOME}/notes.md`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/.cache/claude-sandbox/tripped/x`, { policy }), null);
  });

  it("lets them write Claude Code's own folders, which commands only read, and keeps a deny there", () => {
    const memory = `${HOME}/.claude/projects/p/memory`;
    assert.notEqual(refusal(`${memory}/MEMORY.md`), null);
    assert.equal(refusal(`${memory}/MEMORY.md`, { ownFolders: [memory] }), null);
    assert.equal(refusal(`${memory}/MEMORY.md`, { ownFolders: [`${HOME}/.claude/projects/*/memory`] }), null);
    assert.notEqual(refusal(`${HOME}/.claude/projects/p/s.jsonl`, { ownFolders: [`${HOME}/.claude/projects/*/memory`] }), null);
    assert.notEqual(refusal(`${HOME}/.claude/settings.local.json`, { ownFolders: [`${HOME}/.claude`], policy: withFilesystem({ denyWrite: ['~/.claude/settings.local.json'] }) }), null);
  });

  it('matches the path as Seatbelt does, with the links in it resolved', () => {
    const resolve = (p: string) => p.replace(/^\/tmp(?=\/|$)/, '/private/tmp').replace(`${HOME}/Code/repo/link`, '/etc');
    const policy = withFilesystem({ allowWrite: ['/private/tmp', '~/Code'] });
    assert.equal(refusal('/tmp/x', { policy, resolve }), null);
    assert.notEqual(refusal(`${HOME}/Code/repo/link/hosts`, { policy, resolve }), null);
  });

  it('refuses a path that is not in normal form, rather than drop a .. as text', () => {
    assert.ok(refusal(`${HOME}/Documents/../Code/repo/x`)?.includes('not a plain absolute path'));
    assert.notEqual(refusal(`${HOME}/Code/./repo/x`), null);
    assert.notEqual(refusal(`${HOME}//Code/repo/x`), null);
    assert.equal(refusal(`${HOME}/Code/repo/x`), null);
  });

  it('refuses a path that is not absolute, or none', () => {
    assert.notEqual(refusal('a.txt'), null);
    assert.notEqual(refusal(''), null);
  });
});

describe('readRefusal', () => {
  const same = (p: string) => p;
  type Filesystem = NonNullable<NonNullable<SandboxSettings['sandbox']>['filesystem']>;
  const withSandbox = (filesystem: Partial<Filesystem>, extra: Partial<NonNullable<SandboxSettings['sandbox']>> = {}): SandboxSettings => ({
    ...POLICY,
    sandbox: { ...POLICY.sandbox, ...extra, filesystem: { ...POLICY.sandbox.filesystem, ...filesystem } },
  });
  const refusal = (path: string, { policy = POLICY, resolve = same }: { policy?: SandboxSettings; resolve?: (p: string) => string } = {}) =>
    readRefusal(buildConfig(policy, { cwd: '/var/empty', home: HOME }), path, { home: HOME, resolve, resolveTarget: resolve });

  it('lets the read tools read what allowRead opens inside a closed folder', () => {
    assert.equal(refusal(`${HOME}/Code/repo/src/a.ts`), null);
    assert.equal(refusal(`${HOME}/.claude/plans/plan.md`), null);
  });

  it('refuses the rest of a closed folder, and names the deny', () => {
    const reason = refusal(`${HOME}/Documents/notes.md`);
    assert.ok(reason?.includes(`${HOME}/Documents/notes.md`) && reason.includes('/Users'), reason ?? 'no refusal');
    assert.notEqual(refusal(`${HOME}/.zshrc`), null);
    assert.ok(refusal('/Volumes/disk/x')?.includes('/Volumes'));
  });

  it('lets them read what no deny closes, outside the home folders', () => {
    assert.equal(refusal('/etc/hosts'), null);
    assert.equal(refusal('/private/tmp/x'), null);
    assert.equal(refusal('/opt/tool/policy/settings.json'), null);
  });

  it('refuses what a deny inside an allowRead closes again', () => {
    const policy = withSandbox({ denyRead: ['/Users', '/Volumes', '~/.claude/backups'] });
    assert.ok(refusal(`${HOME}/.claude/backups/x.json`, { policy })?.includes('~/.claude/backups'));
    assert.equal(refusal(`${HOME}/.claude/settings.json`, { policy }), null);
  });

  it('refuses what a Read rule and a credential file close inside an allowRead', () => {
    const policy = { ...withSandbox({}, { credentials: { files: [{ mode: 'deny', path: '~/Code/creds.json' }] } }), permissions: { deny: ['Read(~/Code/secret/**)'] } } as SandboxSettings;
    assert.notEqual(refusal(`${HOME}/Code/secret/key`, { policy }), null);
    assert.notEqual(refusal(`${HOME}/Code/creds.json`, { policy }), null);
    assert.equal(refusal(`${HOME}/Code/repo/a.ts`, { policy }), null);
  });

  it('lets a glob in denyRead close what allowRead opens, and a glob in allowRead open nothing', () => {
    assert.notEqual(refusal(`${HOME}/Code/a/secrets/x`, { policy: withSandbox({ denyRead: ['/Users', '~/Code/*/secrets'] }) }), null);
    assert.equal(refusal(`${HOME}/Code/a/x`, { policy: withSandbox({ denyRead: ['/Users', '~/Code/*/secrets'] }) }), null);
    assert.notEqual(refusal(`${HOME}/Code/x`, { policy: withSandbox({ allowRead: ['~/Co*'] }) }), null);
  });

  it('lets an allowRead open the deny it equals, as sandbox-runtime emits it after the deny', () => {
    assert.equal(refusal(`${HOME}/Code/x`, { policy: withSandbox({ denyRead: ['/Users', '~/Code'] }) }), null);
  });

  it('reads / as holding everything, for a deny or an allowRead of it', () => {
    assert.equal(refusal(`${HOME}/Code/x`, { policy: withSandbox({ denyRead: ['/'] }) }), null);
    assert.notEqual(refusal(`${HOME}/.zshrc`, { policy: withSandbox({ denyRead: ['/'] }) }), null);
    assert.notEqual(refusal(`${HOME}/Code/private/x`, { policy: withSandbox({ denyRead: ['~/Code/private'], allowRead: ['/'] }) }), null);
  });

  it('reads an entry whose bracket set is no valid expression as the path it spells, without failing', () => {
    const policy = withSandbox({ denyRead: ['/Users', '~/Code/app/[user-id]/secret'] });
    assert.equal(refusal('/etc/hosts', { policy }), null);
    assert.notEqual(refusal(`${HOME}/Code/app/[user-id]/secret/key`, { policy }), null);
    assert.equal(refusal(`${HOME}/Code/app/u/secret/key`, { policy }), null);
  });

  it('does not take a sibling with a common prefix for an open folder', () => {
    assert.notEqual(refusal(`${HOME}/Codex/x`), null);
    assert.notEqual(refusal(`${HOME}/.claude.json`), null);
  });

  it('matches the path with its links resolved, and .. resolved', () => {
    const resolve = (p: string) => p.replace(`${HOME}/Code/docs`, `${HOME}/Documents`).replace(`${HOME}/Code/etc`, '/etc');
    assert.notEqual(refusal(`${HOME}/Code/docs/notes.md`, { resolve }), null);
    assert.equal(refusal(`${HOME}/Code/etc/hosts`, { resolve }), null);
    assert.notEqual(refusal(`${HOME}/Code/../Documents/x`), null);
  });

  it('refuses a path that is not absolute, a ~ path among them', () => {
    assert.notEqual(refusal('src/a.ts'), null);
    assert.notEqual(refusal('~/Code/a.ts'), null);
    assert.notEqual(refusal(''), null);
  });
});

describe('the file check, beyond one path', () => {
  const same = (p: string) => p;
  type Sandbox = NonNullable<SandboxSettings['sandbox']>;
  const withFilesystem = (filesystem: Partial<NonNullable<Sandbox['filesystem']>>): SandboxSettings => ({
    ...POLICY,
    sandbox: { ...POLICY.sandbox, filesystem: { ...POLICY.sandbox.filesystem, ...filesystem } },
  });
  const built = (policy: SandboxSettings = POLICY) => buildConfig(policy, { cwd: '/var/empty', home: HOME });
  const check = (resolveTarget: (p: string) => string = same) => ({ home: HOME, resolve: same, resolveTarget });

  it('holds a deny for a name in any letter case, a file that does not exist yet among them', () => {
    const policy = withFilesystem({ allowWrite: ['~/.gradle'], denyWrite: ['~/.gradle/gradle.properties'], denyRead: ['/Users', '~/Code/repo/secrets'] });
    assert.notEqual(writeRefusal(built(policy), `${HOME}/.gradle/GRADLE.PROPERTIES`, check()), null);
    assert.equal(writeRefusal(built(policy), `${HOME}/.gradle/caches/x`, check()), null);
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/repo/SECRETS/key`, check()), null);
    assert.notEqual(readRefusal(built(policy), '/users/dev/Documents/x', check()), null);
  });

  it('checks the path where it really is, through a link to a folder above it', () => {
    const resolveTarget = (p: string) => p.replace(`${HOME}/Code/repo/up`, HOME).replace(`${HOME}/Code/repo/root`, '/');
    assert.notEqual(readRefusal(built(), `${HOME}/Code/repo/up`, check(resolveTarget)), null);
    assert.notEqual(searchRefusal(built(), `${HOME}/Code/repo/up`, check(resolveTarget)), null);
    assert.notEqual(searchRefusal(built(), `${HOME}/Code/repo/root`, check(resolveTarget)), null);
    assert.notEqual(writeRefusal(built(), `${HOME}/Code/repo/up/.zshrc`, check(resolveTarget)), null);
  });

  it('lets a search start where everything below is readable', () => {
    assert.equal(searchRefusal(built(), `${HOME}/Code/repo`, check()), null);
    assert.equal(searchRefusal(built(), '/opt/tool', check()), null);
  });

  it('refuses a search that would reach a closed folder below where it starts, and names it', () => {
    const reason = searchRefusal(built(), '/', check());
    assert.ok(reason?.includes('/Users'), reason ?? 'no refusal');
    assert.notEqual(searchRefusal(built(withFilesystem({ denyRead: ['/Users', '~/.claude/backups'] })), `${HOME}/.claude`, check()), null);
    assert.equal(searchRefusal(built(withFilesystem({ denyRead: ['/Users', '~/.claude/backups'] })), `${HOME}/.claude/plans`, check()), null);
  });

  it('lets a search start in a folder an allowRead equal to its deny opens again whole', () => {
    assert.equal(searchRefusal(built(withFilesystem({ denyRead: ['/Users', '~/Code'] })), `${HOME}/Code`, check()), null);
    assert.notEqual(searchRefusal(built(withFilesystem({ denyRead: ['/Users', '~/Code/private'] })), `${HOME}/Code`, check()), null);
  });

  it('refuses a search anywhere in the folders a glob deny starts in', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/*/secrets'] });
    assert.notEqual(searchRefusal(built(policy), `${HOME}/Code`, check()), null);
    assert.notEqual(searchRefusal(built(policy), `${HOME}/Code/repo`, check()), null);
    assert.equal(searchRefusal(built(policy), `${HOME}/.claude/plans`, check()), null);
  });

  it('holds a glob deny for a name with a newline in it, below the match or in a ** part', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/*/secrets'], denyWrite: ['~/Code/*/secrets', '~/Code/**/settings.local.json'] });
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/a/secrets/k\ny`, check()), null);
    assert.notEqual(writeRefusal(built(policy), `${HOME}/Code/a/secrets/k\ny`, check()), null);
    assert.notEqual(writeRefusal(built(policy), `${HOME}/Code/a\nb/c/settings.local.json`, check()), null);
    assert.equal(readRefusal(built(policy), `${HOME}/Code/a/public/k\ny`, check()), null);
  });

  it('follows a link in a deny to a folder above it, as sandbox-runtime resolves a deny', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/repo/private'] });
    const resolveDeny = (p: string) => p.replace(`${HOME}/Code/repo/private`, `${HOME}/Code/repo`);
    const resolveTarget = (p: string) => p.replace(`${HOME}/Code/repo/private/`, `${HOME}/Code/repo/`);
    const linked = { home: HOME, resolve: same, resolveDeny, resolveTarget };
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/repo/private/token`, linked), null);
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/repo/token`, linked), null);
    assert.equal(readRefusal(built(policy), `${HOME}/Code/other/token`, linked), null);
  });

  it('weighs each spelling of a deny on its own, as sandbox-runtime gives each a rule', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/repo/up'], allowRead: ['~/Code/repo', '~/.claude'] });
    const resolveDeny = (p: string) => p.replace(`${HOME}/Code/repo/up`, `${HOME}/Code/repo`);
    const linked = { home: HOME, resolve: same, resolveDeny, resolveTarget: same };
    assert.equal(readRefusal(built(policy), `${HOME}/Code/repo/file`, linked), null);
  });

  it('reads a trailing /** as the folder and everything below it, as sandbox-runtime strips it', () => {
    const policy = withFilesystem({ allowWrite: ['~/Code'], denyWrite: ['~/Code/repo/token/**'] });
    assert.notEqual(writeRefusal(built(policy), `${HOME}/Code/repo/token`, check()), null);
    assert.notEqual(writeRefusal(built(policy), `${HOME}/Code/repo/token/x`, check()), null);
    assert.equal(writeRefusal(built(policy), `${HOME}/Code/repo/other`, check()), null);
  });

  it('keeps a deny inside an allowRead final, whatever allowRead lies deeper', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/private'], allowRead: ['~/Code', '~/.claude', '~/Code/private/public'] });
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/private/public/key`, check()), null);
    assert.equal(readRefusal(built(policy), `${HOME}/Code/repo/a.ts`, check()), null);
  });

  it('lets no allowRead open a credential file', () => {
    const policy = { ...withFilesystem({ allowRead: ['~/Code', '~/.claude', '~/Code/vault/cache'] }) };
    policy.sandbox = { ...policy.sandbox, credentials: { files: [{ mode: 'deny', path: '~/Code/vault' }] } };
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/vault/cache/token`, check()), null);
    assert.notEqual(searchRefusal(built(policy), `${HOME}/Code/vault/cache`, check()), null);
  });

  it('reads a glob entry as the path it spells as well as a pattern', () => {
    const policy = withFilesystem({ denyRead: ['/Users', '~/Code/app/[id]/secret'], denyWrite: ['~/Code/app/[id]/secret'] });
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/app/[id]/secret/key`, check()), null);
    assert.notEqual(writeRefusal(built(policy), `${HOME}/Code/app/[id]/secret/key`, check()), null);
    assert.notEqual(readRefusal(built(policy), `${HOME}/Code/app/i/secret/key`, check()), null);
    assert.equal(readRefusal(built(policy), `${HOME}/Code/app/[id]/page.tsx`, check()), null);
  });

  it("refuses the data volume's own names for folders the root shows by shorter ones", () => {
    const reason = readRefusal(built(), '/System/Volumes/Data/Users/dev/Documents/x', check());
    assert.ok(reason?.includes('/System/Volumes/Data'), reason ?? 'no refusal');
    assert.notEqual(readRefusal(built(), '/System/Volumes/Data/Users/dev/Code/repo/a.ts', check()), null);
    assert.notEqual(writeRefusal(built(), '/System/Volumes/Data/Users/dev/Code/repo/a.ts', check()), null);
    assert.notEqual(readRefusal(built(), '/system/volumes/data/users/dev/.zshrc', check()), null);
    const resolveTarget = (p: string) => p.replace(`${HOME}/Code/repo/data`, '/System/Volumes/Data/Users/dev');
    assert.notEqual(readRefusal(built(), `${HOME}/Code/repo/data/.zshrc`, check(resolveTarget)), null);
    assert.ok(searchRefusal(built(), '/System', check())?.includes('/System/Volumes/Data'));
    assert.equal(searchRefusal(built(), '/System/Library', check()), null);
    assert.equal(readRefusal(built(), '/System/Library/CoreServices/SystemVersion.plist', check()), null);
  });

  it('refuses a search of a folder it could not read, or of a relative path', () => {
    assert.notEqual(searchRefusal(built(), `${HOME}/Documents`, check()), null);
    assert.notEqual(searchRefusal(built(), 'src', check()), null);
  });
});

describe('policyProblem', () => {
  const ok = { sandbox: { filesystem: { denyRead: ['/Users'] }, network: { allowedDomains: [] } } };

  it('accepts a policy with read denies and a domain list', () => {
    assert.equal(policyProblem(ok), null);
    assert.equal(policyProblem(POLICY), null);
  });

  it('accepts the policy that comes with the sandbox, which holds only what the helper reads', () => {
    const shipped = JSON.parse(readFileSync(new URL('../policy/settings.json', import.meta.url), 'utf8')) as SandboxSettings;
    assert.equal(policyProblem(shipped), null);
    assert.deepEqual(Object.keys(shipped), ['sandbox']);
    for (const claudeCodesOwn of ['enabled', 'failIfUnavailable', 'autoAllowBashIfSandboxed', 'allowUnsandboxedCommands']) {
      assert.equal(claudeCodesOwn in (shipped.sandbox ?? {}), false, `sandbox.${claudeCodesOwn} belongs in Claude Code's own settings`);
    }
  });

  it('refuses a policy whose settings sit one level deeper', () => {
    assert.equal(policyProblem({ settings: ok }), 'it has no sandbox settings');
  });

  it('refuses a policy without read denies, which would leave every file readable', () => {
    assert.equal(policyProblem({ sandbox: { filesystem: {}, network: { allowedDomains: [] } } }), 'it has no sandbox.filesystem.denyRead list');
    assert.equal(policyProblem({ sandbox: { filesystem: { denyRead: [] }, network: { allowedDomains: [] } } }), 'it has no sandbox.filesystem.denyRead list');
  });

  it('refuses a policy without a domain list', () => {
    assert.equal(policyProblem({ sandbox: { filesystem: { denyRead: ['/Users'] } } }), 'it has no sandbox.network.allowedDomains list');
  });

  it('refuses deniedLocalPorts that is not a list of ports', () => {
    const ports = (deniedLocalPorts: unknown) => ({ sandbox: { ...ok.sandbox, network: { ...ok.sandbox.network, deniedLocalPorts } } });
    assert.equal(policyProblem(ports([1, 15003, 65535])), null);
    for (const bad of ['15003', ['15003'], [0], [65536], [150.03], [null]]) {
      assert.equal(policyProblem(ports(bad)), 'its sandbox.network.deniedLocalPorts is not a list of ports', JSON.stringify(bad));
    }
  });

  it('refuses permissions.deny that is not a list of rules', () => {
    assert.equal(policyProblem({ ...ok, permissions: { deny: 'Read(~/.aws)' } }), 'its permissions.deny is not a list of rules');
    assert.equal(policyProblem({ ...ok, permissions: [] }), 'its permissions are not an object');
  });

  it('refuses credentials whose variables or files are not lists of entries, each denied or masked', () => {
    const withCredentials = (credentials: unknown) => ({ sandbox: { ...ok.sandbox, credentials } });
    assert.equal(policyProblem(withCredentials({ envVars: [{ name: 'GH_TOKEN', mode: 'mask' }] })), null);
    assert.equal(policyProblem(withCredentials({ files: [] })), null);
    assert.equal(policyProblem(withCredentials({ files: [{ path: '~/.aws', mode: 'deny' }] })), null);
    assert.equal(policyProblem(withCredentials([])), 'its sandbox.credentials is not an object');
    for (const files of [{ path: '~/.aws', mode: 'deny' }, ['~/.aws'], [{ path: '~/.aws' }], [{ path: '~/.aws', mode: 'hide' }], [{ path: '', mode: 'deny' }], [{ mode: 'deny' }]]) {
      assert.equal(policyProblem(withCredentials({ files })), 'its sandbox.credentials.files is not a list of files, each with a path and mode deny or mask');
    }
    for (const envVars of [{ name: 'GH_TOKEN', mode: 'deny' }, 'GH_TOKEN', [{ mode: 'deny' }], ['GH_TOKEN'], [{ name: 'GH_TOKEN' }], [{ name: 'GH_TOKEN', mode: 'hide' }], [{ name: 'GH_TOKEN ', mode: 'deny' }], [{ name: '1TOKEN', mode: 'deny' }], [{ name: '', mode: 'deny' }]]) {
      assert.equal(policyProblem(withCredentials({ envVars })), 'its sandbox.credentials.envVars is not a list of variables, each with a variable name and mode deny or mask');
    }
  });

  it('refuses what is not a policy at all', () => {
    for (const v of [null, [], 'x', 1]) assert.equal(policyProblem(v), 'it has no sandbox settings');
  });
});

describe('socketProblem', () => {
  const real = (p: string) => p.replace(/^\/tmp(?=\/|$)/, '/private/tmp');
  const withSockets = (allowUnixSockets: string[]) => ({ ...build().config, network: { ...build().config.network, allowUnixSockets } });

  it('accepts a socket in a folder no socket rule reaches', () => {
    assert.equal(socketProblem(`${HOME}/.cache/claude-sandbox/daemon.sock`, withSockets(['/private/tmp', '~/.orbstack/run/docker.sock']), HOME, real), null);
  });

  it('refuses a socket under a folder whose sockets sandboxed commands may use, links resolved', () => {
    assert.match(socketProblem('/tmp/h/daemon.sock', withSockets(['/private/tmp']), HOME, real) ?? '', /under \/private\/tmp, whose sockets/);
    assert.match(socketProblem(`${HOME}/.cache/x/daemon.sock`, withSockets(['~/.cache']), HOME, real) ?? '', /under ~\/.cache/);
  });

  it('refuses a socket a rule names itself, and any socket when a rule opens /', () => {
    assert.match(socketProblem(`${HOME}/.cache/s/daemon.sock`, withSockets([`${HOME}/.cache/s/daemon.sock`]), HOME, real) ?? '', /whose sockets/);
    assert.match(socketProblem(`${HOME}/.cache/s/daemon.sock`, withSockets(['/']), HOME, real) ?? '', /whose sockets/);
  });

  it('refuses a relative socket entry, which would mean another folder for every working directory', () => {
    assert.match(socketProblem(`${HOME}/.cache/s/daemon.sock`, withSockets(['run/sockets']), HOME, real) ?? '', /not an absolute path/);
  });

  it('does not take a sibling with a common prefix for the folder itself', () => {
    assert.equal(socketProblem(`${HOME}/.cache-other/daemon.sock`, withSockets(['~/.cache']), HOME, real), null);
  });
});

describe('extraRules', () => {
  const roots = ['/Users/dev/Code/repo', '/Users/dev/Code/odd "name"'];
  const rules = extraRules(roots, '; base rules\n(allow ipc-sysv-sem)');

  it('starts with the static rules file', () => {
    assert.ok(rules.startsWith('; base rules\n(allow ipc-sysv-sem)\n'));
  });

  it('lets every checkout create its .claude and its .git, and nothing more', () => {
    const line = rules.split('\n').find(l => l.startsWith('(allow file-write-create '));
    assert.ok(line);
    for (const root of roots) {
      for (const name of ['.claude', '.git']) assert.ok(line.includes(`(literal ${JSON.stringify(`${root}/${name}`)})`), `${root}/${name}`);
    }
    assert.equal(line.match(/\(literal /g)?.length, roots.length * 2, line);
  });

  it("closes the policy's deniedLocalPorts to the command's own connections, right after the static rules", () => {
    const lines = extraRules([], '; base', [], [15001, 15003]).split('\n');
    assert.equal(lines[2], '(deny network-outbound (remote ip "localhost:15001") (remote ip "localhost:15003"))');
    assert.equal(extraRules([], '; base').includes('network-outbound'), false);
  });

  it('allows nothing at all without a root, since a rule with no path would allow it anywhere', () => {
    const none = extraRules([], '; base', ['/Users/dev/.ssh']);
    assert.deepEqual(none.split('\n').filter(l => l.startsWith('(allow')), []);
    assert.ok(none.includes('(deny '), none);
  });

  it("leaves sandbox-runtime's protection against moving a checkout, its .claude or its .git in place", () => {
    assert.equal(rules.split('\n').some(l => l.startsWith('(allow file-write-unlink file-write-create ')), false);
  });

  it('opens every listed path in every checkout, naming all three write operations', () => {
    const lines = rules.split('\n').filter(l => l.startsWith('(allow file-write*'));
    assert.equal(lines.length, roots.length * OPENED_IN_CHECKOUTS.length);
    for (const l of lines) assert.ok(l.startsWith(`(allow ${WRITE_OPERATIONS} (require-all (subpath `), l);
  });

  it('quotes each checkout as a Seatbelt string', () => {
    assert.ok(rules.includes('(subpath "/Users/dev/Code/odd \\"name\\"")'));
  });

  it('states the managed write denies again at the end, so an opening cannot override them', () => {
    const withDenies = extraRules(roots, '; base', ['/Users/dev/Code/repo/.git/hooks', '/**/.claude/settings.local.json']);
    const last = withDenies.split('\n').at(-1) ?? '';
    assert.ok(last.startsWith(`(deny ${WRITE_OPERATIONS} `), last);
    assert.ok(last.includes('(subpath "/Users/dev/Code/repo/.git/hooks")'), last);
    assert.ok(last.includes(String.raw`(regex #"^/(.*/)?\.claude/settings\.local\.json(/.*)?$")`), last);
  });

  it('adds no deny when the policy has none', () => {
    assert.ok(!rules.includes('(deny '));
  });

  it('writes the regexes as raw strings', () => {
    assert.ok(rules.includes(String.raw`(regex #"/\.claude/(commands|agents)(/.*)?$")`));
  });
});

describe('OPENED_IN_CHECKOUTS', () => {
  const opens = (path: string) => OPENED_IN_CHECKOUTS.some(rx => new RegExp(rx).test(path));

  for (const p of [
    '/r/.idea',
    '/r/.idea/workspace.xml',
    '/r/node_modules/x/.idea/a.iml',
    '/r/.vscode/tasks.json',
    '/r/.claude/commands',
    '/r/.claude/commands/review.md',
    '/r/sub/.claude/agents/a.md',
    '/r/.mcp.json',
    '/r/.git/hooks',
    '/r/.git/hooks/pre-commit',
    '/r/sub/new/.git/hooks/pre-commit.sample',
    '/r/.gitmodules',
    '/r/sub/cloned/.gitmodules',
  ]) {
    it(`opens ${p}`, () => assert.equal(opens(p), true));
  }

  // What sandbox-runtime keeps closed as Claude Code's sandbox does: .gitconfig, which git does not
  // read in a checkout of its own, and the shell and ripgrep startup files. git's own .git/config is
  // opened through sandbox-runtime's allowGitConfig instead.
  for (const p of ['/r/.git/config', '/r/.gitconfig', '/r/.bashrc', '/r/sub/.zshrc', '/r/.profile', '/r/.ripgreprc']) {
    it(`leaves ${p} to sandbox-runtime`, () => assert.equal(opens(p), false));
  }

  for (const p of ['/r/.git/objects/ab/cd', '/r/.git/configx', '/r/.ideas/x', '/r/x.idea', '/r/.claude/settings.local.json', '/r/.claude/commandsx', '/r/.gitmodules.bak', '/r/.mcp.json.bak', '/r/x.profile', '/r/.profile.d/x']) {
    it(`leaves ${p} alone`, () => assert.equal(opens(p), false));
  }
});

describe('denyFilter', () => {
  const matches = (pattern: string, path: string) => {
    const rx = /^\(regex #"(.*)"\)$/.exec(denyFilter(pattern))?.[1];
    return rx !== undefined && new RegExp(rx).test(path);
  };

  it('names a path as a subpath', () => {
    assert.equal(denyFilter('/Users/dev/.npmrc'), '(subpath "/Users/dev/.npmrc")');
  });

  it('lets ** cross folders and * stay within one', () => {
    assert.equal(matches('/Users/dev/Code/**/.claude/settings.local.json', '/Users/dev/Code/a/b/.claude/settings.local.json'), true);
    assert.equal(matches('/Users/dev/Code/**/.claude/settings.local.json', '/Users/dev/Code/.claude/settings.local.json'), true);
    assert.equal(matches('/tmp/claude-*/bash-edit-diff', '/tmp/claude-501/bash-edit-diff/x'), true);
    assert.equal(matches('/tmp/claude-*/bash-edit-diff', '/tmp/claude-501/a/bash-edit-diff'), false);
  });

  it('keeps a bracket set a set, as sandbox-runtime reads it', () => {
    assert.equal(matches('/r/.vscode/profile[12].json', '/r/.vscode/profile1.json'), true);
    assert.equal(matches('/r/.vscode/profile[12].json', '/r/.vscode/profile3.json'), false);
  });

  it('takes a leading ^ in a set as a member, as sandbox-runtime does', () => {
    assert.equal(matches('/r/.vscode/profile[^a].json', '/r/.vscode/profilea.json'), true);
    assert.equal(matches('/r/.vscode/profile[^a].json', '/r/.vscode/profile^.json'), true);
    assert.equal(matches('/r/.vscode/profile[^a].json', '/r/.vscode/profileb.json'), false);
  });

  it('names a literal entry as a subpath, glob characters and all', () => {
    assert.equal(denyFilter({ path: '/Users/dev/.cache/a[1]', literal: true }), '(subpath "/Users/dev/.cache/a[1]")');
  });

  it('takes the dots of a glob literally', () => {
    assert.equal(matches('/r/*.json', '/r/axjson'), false);
  });
});

describe('injectRules', () => {
  const wrapped = `env SANDBOX_RUNTIME=1 /usr/bin/sandbox-exec -p '(version 1)\n; doesn'"'"'t\n(deny default)' /opt/homebrew/bin/bash -c 'echo hi'`;

  it('puts the rules at the end of the profile, before the shell', () => {
    const out = injectRules(wrapped, '(allow ipc-sysv-sem)');
    assert.ok(out);
    assert.ok(out.includes(`(deny default)\n(allow ipc-sysv-sem)\n' /opt/homebrew/bin/bash -c 'echo hi'`), out);
  });

  it("does not stop at a ' the profile itself escapes", () => {
    const out = injectRules(wrapped, '(allow x)');
    assert.ok(out);
    assert.ok(out.indexOf('(allow x)') > out.indexOf('(deny default)'));
  });

  it('finds the profile when the shell path is quoted for having a space', () => {
    const quotedShell = `env /usr/bin/sandbox-exec -p '(version 1)' '/Users/dev/Build Tools/bash' -c 'echo hi'`;
    assert.ok(injectRules(quotedShell, '(allow ipc-sysv-sem)')?.includes("(version 1)\n(allow ipc-sysv-sem)\n' '/Users/dev/Build Tools/bash' -c"));
  });

  it('finds the profile when the shell path has a space and an apostrophe', () => {
    const shell = `'/Users/dev/Build Tools/O'"'"'Brien/bash'`;
    const wrapped = `env /usr/bin/sandbox-exec -p '(version 1)' ${shell} -c 'echo hi'`;
    assert.ok(injectRules(wrapped, '(allow ipc-sysv-sem)')?.includes(`(allow ipc-sysv-sem)\n' ${shell} -c`));
  });

  it('finds the end of a profile past an escaped quote that looks like a shell', () => {
    const wrapped = `env /usr/bin/sandbox-exec -p '(version 1)\n(allow file-read* (subpath "/O'"'"' Tools -c Notes"))' /bin/bash -c 'echo hi'`;
    assert.ok(injectRules(wrapped, '(allow ipc-sysv-sem)')?.includes(`Notes"))\n(allow ipc-sysv-sem)\n' /bin/bash -c`));
  });

  it("escapes a ' in the rules for the single-quoted profile", () => {
    const out = injectRules(wrapped, "; Cypress' runner");
    assert.ok(out);
    assert.ok(out.includes(`; Cypress'"'"' runner`), out);
  });

  it('gives null when there is no profile to add to', () => {
    assert.equal(injectRules("/opt/homebrew/bin/bash -c 'echo hi'", '(allow x)'), null);
  });
});

describe('projectSettingsFiles', () => {
  const REPO = { toplevel: `${HOME}/Code/repo`, commonDir: `${HOME}/Code/repo/.git` };

  it("names the repository root's settings.json, then cwd's, and no settings.local.json", () => {
    assert.deepEqual(projectSettingsFiles(`${HOME}/Code/repo/sub`, REPO), [
      `${HOME}/Code/repo/.claude/settings.json`,
      `${HOME}/Code/repo/sub/.claude/settings.json`,
    ]);
  });

  it('names a directory once when cwd is the root', () => {
    assert.deepEqual(projectSettingsFiles(REPO.toplevel, REPO), [`${HOME}/Code/repo/.claude/settings.json`]);
  });

  it('names only cwd outside a repository', () => {
    assert.deepEqual(projectSettingsFiles('/tmp/x', null), ['/tmp/x/.claude/settings.json']);
  });
});

describe('exclusionPatterns', () => {
  it('merges every layer, each pattern once, in order', () => {
    const managed: SandboxSettings = { sandbox: { excludedCommands: ['git rebase *', 'git pull'] } };
    const project: SandboxSettings = { sandbox: { excludedCommands: ['xcrun simctl list *', 'git pull'] } };
    const local: SandboxSettings = { sandbox: { excludedCommands: ['code *'] } };
    assert.deepEqual(exclusionPatterns([managed, null, project, local]), ['git rebase *', 'git pull', 'xcrun simctl list *', 'code *']);
  });

  it('gives nothing when no layer has a list', () => {
    assert.deepEqual(exclusionPatterns([null, {}, { sandbox: {} }]), []);
  });
});

describe('withDeveloperSettings', () => {
  const merge = (developer: unknown) => withDeveloperSettings(POLICY, developer, HOME);
  const developer = (filesystem: Record<string, unknown> = {}, network: Record<string, unknown> = {}) => ({ sandbox: { filesystem, network } });
  // The lists of a merged policy, read without narrowing it.
  const filesystemOf = (settings: SandboxSettings) => settings.sandbox?.filesystem ?? {};
  const networkOf = (settings: SandboxSettings) => settings.sandbox?.network ?? {};

  it("adds the developer's entries after the policy's, list by list", () => {
    const merged = merge(
      developer(
        { allowRead: ['~/Downloads'], allowWrite: ['~/Documents/notes'], denyRead: ['~/Downloads/private'], denyWrite: ['~/Documents/notes/keep'] },
        { allowedDomains: ['example.com'], deniedDomains: ['evil.example.com'], allowUnixSockets: ['~/.ssh-agent.sock'], allowMachLookup: ['com.apple.CoreSimulator.*'] },
      ),
    );
    assert.deepEqual(filesystemOf(merged), {
      allowRead: ['~/Code', '~/.claude', '~/Downloads'],
      allowWrite: ['/tmp', '~/.npm', '~/Code', '~/Documents/notes'],
      denyRead: ['/Users', '/Volumes', '~/Downloads/private'],
      denyWrite: ['~/.gradle/gradle.properties', '~/Documents/notes/keep'],
    });
    assert.deepEqual(networkOf(merged), {
      allowLocalBinding: true,
      allowMachLookup: ['com.apple.FSEvents', 'com.apple.CoreSimulator.*'],
      allowUnixSockets: ['/private/tmp', '~/.ssh-agent.sock'],
      allowedDomains: ['github.com', 'example.com'],
      deniedDomains: ['sqladmin.googleapis.com', 'evil.example.com'],
    });
  });

  it('keeps the rest of the policy, and takes nothing else from the developer', () => {
    const merged = merge({
      permissions: { deny: [] },
      sandbox: { allowAppleEvents: false, credentials: { files: [] }, excludedCommands: ['cat *'], network: { allowLocalBinding: false, deniedLocalPorts: [3000] } },
    });
    assert.deepEqual(merged, POLICY);
  });

  it('leaves the policy it was given as it was', () => {
    const before = structuredClone(POLICY);
    merge(developer({ allowRead: ['~/Downloads'] }, { allowedDomains: ['example.com'] }));
    assert.deepEqual(POLICY, before);
  });

  it('reads a path as Claude Code does in user settings: / and // from the root, ~/ from home, the rest from ~/.claude', () => {
    const merged = merge(developer({ allowRead: ['/opt/tools', '//opt/other', '~/x/', './out', 'out', '.', '../Code/notes'] }));
    assert.deepEqual(filesystemOf(merged).allowRead?.slice(2), [
      '/opt/tools',
      '/opt/other',
      '~/x',
      `${HOME}/.claude/out`,
      `${HOME}/.claude/out`,
      `${HOME}/.claude`,
      `${HOME}/Code/notes`,
    ]);
  });

  it('leaves sockets, domains and services as written', () => {
    const merged = merge(developer({}, { allowUnixSockets: ['/var/run/docker.sock'], allowedDomains: ['localhost:3000', '[::1]:8080'], allowMachLookup: ['com.apple.x'] }));
    assert.deepEqual(networkOf(merged).allowUnixSockets, ['/private/tmp', '/var/run/docker.sock']);
    assert.deepEqual(networkOf(merged).allowedDomains, ['github.com', 'localhost:3000', '[::1]:8080']);
    assert.deepEqual(networkOf(merged).allowMachLookup, ['com.apple.FSEvents', 'com.apple.x']);
  });

  it('leaves out a path allowance of the home folder or a folder above it, however it is spelled', () => {
    const everything = ['~', '~/', '/', '//', '/**', '~/**', '/Users', '/Users/', HOME, `${HOME}/`, '/users/DEV', '~/Code/..'];
    // A relative path is read from ~/.claude in a filesystem list, so .. there is the home folder.
    const merged = merge(
      developer({ allowRead: [...everything, '..', '*', '~/Downloads'], allowWrite: [...everything, '*', '/Users/dev2'] }, { allowUnixSockets: [...everything, '*', '~/.ssh-agent.sock'] }),
    );
    assert.deepEqual(filesystemOf(merged).allowRead, ['~/Code', '~/.claude', '~/Downloads']);
    assert.deepEqual(filesystemOf(merged).allowWrite, ['/tmp', '~/.npm', '~/Code', '/Users/dev2']);
    assert.deepEqual(networkOf(merged).allowUnixSockets, ['/private/tmp', '~/.ssh-agent.sock']);
  });

  it('leaves out a bare * among domains, with a port as well, and among services', () => {
    const merged = merge(developer({}, { allowedDomains: ['*', '*:443', '*.example.com'], allowMachLookup: ['*', 'com.apple.CoreSimulator.*'] }));
    assert.deepEqual(networkOf(merged).allowedDomains, ['github.com', '*.example.com']);
    assert.deepEqual(networkOf(merged).allowMachLookup, ['com.apple.FSEvents', 'com.apple.CoreSimulator.*']);
  });

  it('keeps the same entries in a deny list, where they close rather than open', () => {
    const merged = merge(developer({ denyRead: ['~', '*'], denyWrite: ['/'] }, { deniedDomains: ['*'] }));
    assert.deepEqual(filesystemOf(merged).denyRead, ['/Users', '/Volumes', '~', `${HOME}/.claude/*`]);
    assert.deepEqual(filesystemOf(merged).denyWrite, ['~/.gradle/gradle.properties', '/']);
    assert.deepEqual(networkOf(merged).deniedDomains, ['sqladmin.googleapis.com', '*']);
  });

  it('adds lists the policy does not have', () => {
    const policy: SandboxSettings = { sandbox: { filesystem: { denyRead: ['/Users'] }, network: { allowedDomains: [] } } };
    const merged = withDeveloperSettings(policy, developer({ allowWrite: ['~/x'] }, { allowUnixSockets: ['/tmp/x.sock'] }), HOME);
    assert.deepEqual(filesystemOf(merged).allowWrite, ['~/x']);
    assert.deepEqual(networkOf(merged).allowUnixSockets, ['/tmp/x.sock']);
  });

  it('adds nothing from a file that is not settings, or has one of the lists in another shape', () => {
    for (const file of [
      null,
      'text',
      [],
      {},
      { sandbox: null },
      { sandbox: [] },
      { sandbox: { filesystem: [] } },
      { sandbox: { network: 'x' } },
      { sandbox: { filesystem: { allowRead: ['~/Downloads'] }, network: null } },
      developer({ allowRead: ['~/Downloads'], denyRead: null }),
      developer({ allowRead: '~/Downloads' }),
      developer({ allowRead: ['~/Downloads'], allowWrite: [1] }),
      developer({ allowRead: ['~/Downloads'] }, { allowedDomains: { 0: 'example.com' } }),
    ]) {
      assert.equal(merge(file), POLICY, JSON.stringify(file));
    }
  });
});

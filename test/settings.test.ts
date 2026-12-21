// node --test test/settings.test.ts

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { SandboxSettings } from '../lib/policy.ts';
import { type Layer, type Scope, layerProblem, mergeLayers, openReadsWarning, resolvePath, trustedBy } from '../lib/settings.ts';

const HOME = '/Users/dev';
const bases = { home: HOME, configDir: `${HOME}/.claude-personal`, project: `${HOME}/Code/app` };
const layer = (scope: Scope, sandbox: unknown): Layer => ({ scope, source: `${scope}.json`, settings: { sandbox } });
const merge = (...layers: Layer[]) => mergeLayers(layers, bases).sandbox ?? {};

describe('layerProblem', () => {
  it('accepts a file without a sandbox block, and one with Claude Code keys the sandbox does not read', () => {
    assert.equal(layerProblem({}), null);
    assert.equal(layerProblem({ sandbox: { enabled: false, failIfUnavailable: true } }), null);
    assert.equal(layerProblem({ env: { X: '1' } }), null);
  });

  it("accepts every key the sandbox reads, and this sandbox's own", () => {
    const sandbox = {
      allowAppleEvents: true,
      enableWeakerNetworkIsolation: true,
      allowUnsandboxedCommands: false,
      excludedCommands: ['git status'],
      filesystem: { allowRead: ['.'], allowWrite: ['.'], denyRead: ['~'], denyWrite: ['./.env'], allowManagedReadPathsOnly: true },
      network: { allowedDomains: ['github.com'], deniedDomains: [], allowUnixSockets: [], allowMachLookup: [], allowLocalBinding: true, allowManagedDomainsOnly: false, deniedLocalPorts: [1, 65535] },
      credentials: { envVars: [{ name: 'GH_TOKEN', mode: 'mask' }], files: [{ path: '~/.aws', mode: 'deny' }] },
      seatbelt: { profiles: ['./seatbelt/git.sb', '~/sandbox.sb'] },
    };
    assert.equal(layerProblem({ sandbox }), null);
  });

  it('refuses what is not a settings object', () => {
    for (const v of [null, [], 'x', 1]) assert.equal(layerProblem(v), 'it is not a settings object');
  });

  it('refuses a block or a list in another shape, rather than skip it and open what its denies close', () => {
    assert.equal(layerProblem({ sandbox: [] }), 'its sandbox is not an object');
    assert.equal(layerProblem({ sandbox: { filesystem: { denyRead: '~' } } }), 'its sandbox.filesystem.denyRead is not a list of paths');
    assert.equal(layerProblem({ sandbox: { network: { allowedDomains: [1] } } }), 'its sandbox.network.allowedDomains is not a list');
    assert.equal(layerProblem({ sandbox: { excludedCommands: 'ls' } }), 'its sandbox.excludedCommands is not a list of commands');
    assert.equal(layerProblem({ sandbox: { allowAppleEvents: 'yes' } }), 'its sandbox.allowAppleEvents is not true or false');
  });

  it('refuses deniedLocalPorts that is not a list of ports', () => {
    for (const bad of ['15003', ['15003'], [0], [65536], [150.03], [null]]) {
      assert.equal(layerProblem({ sandbox: { network: { deniedLocalPorts: bad } } }), 'its sandbox.network.deniedLocalPorts is not a list of ports', JSON.stringify(bad));
    }
  });

  it('refuses credentials whose variables or files are not lists of entries, each denied or masked', () => {
    const withCredentials = (credentials: unknown) => ({ sandbox: { credentials } });
    assert.equal(layerProblem(withCredentials([])), 'its sandbox.credentials is not an object');
    for (const files of [{ path: '~/.aws', mode: 'deny' }, ['~/.aws'], [{ path: '~/.aws' }], [{ path: '~/.aws', mode: 'hide' }], [{ path: '', mode: 'deny' }]]) {
      assert.equal(layerProblem(withCredentials({ files })), 'its sandbox.credentials.files is not a list of files, each with a path and mode deny or mask');
    }
    for (const envVars of [['GH_TOKEN'], [{ name: 'GH_TOKEN' }], [{ name: 'GH_TOKEN ', mode: 'deny' }], [{ name: '1TOKEN', mode: 'deny' }]]) {
      assert.equal(layerProblem(withCredentials({ envVars })), 'its sandbox.credentials.envVars is not a list of variables, each with a variable name and mode deny or mask');
    }
  });

  it('refuses a key of its own seatbelt block it does not read, whose rules would be lost', () => {
    for (const key of ['presets', 'rules']) {
      assert.equal(
        layerProblem({ sandbox: { seatbelt: { [key]: ['git'] } } }),
        `its sandbox.seatbelt has ${key}, which the sandbox does not read: it takes Seatbelt rules from the files sandbox.seatbelt.profiles names`,
      );
    }
  });

  it('refuses profiles that are not a list of paths', () => {
    for (const profiles of ['git.sb', [1], [''], {}]) {
      assert.equal(layerProblem({ sandbox: { seatbelt: { profiles } } }), 'its sandbox.seatbelt.profiles is not a list of paths');
    }
  });
});

describe('resolvePath', () => {
  it('reads a path as Claude Code does: / and // from the root, ~/ from home, the rest from the layer\'s start', () => {
    assert.equal(resolvePath('/opt/tools', 'project', bases), '/opt/tools');
    assert.equal(resolvePath('//opt/other', 'project', bases), '/opt/other');
    assert.equal(resolvePath('~/x/', 'project', bases), '~/x');
    assert.equal(resolvePath('~', 'user', bases), '~');
  });

  it("starts a relative path at the project in a project's or managed settings", () => {
    for (const scope of ['project', 'local', 'managed'] as const) {
      assert.equal(resolvePath('.', scope, bases), `${HOME}/Code/app`);
      assert.equal(resolvePath('./dist', scope, bases), `${HOME}/Code/app/dist`);
      assert.equal(resolvePath('**/.env', scope, bases), `${HOME}/Code/app/**/.env`);
      assert.equal(resolvePath('../shared', scope, bases), `${HOME}/Code/shared`);
    }
  });

  it("starts one at the configuration folder in the user's settings", () => {
    assert.equal(resolvePath('notes', 'user', bases), `${HOME}/.claude-personal/notes`);
    assert.equal(resolvePath('.', 'user', bases), `${HOME}/.claude-personal`);
  });
});

describe('mergeLayers', () => {
  it('combines the lists of every layer, lowest first, each entry once, its paths resolved', () => {
    const merged = merge(
      layer('user', { filesystem: { allowRead: ['~/.npm'], denyRead: ['/Users'] }, network: { allowedDomains: ['registry.npmjs.org'] } }),
      layer('project', { filesystem: { allowRead: ['.', '~/.npm'], allowWrite: ['.'] }, network: { allowedDomains: ['github.com'] } }),
      layer('local', { filesystem: { denyWrite: ['./.env'] }, excludedCommands: ['git status'] }),
      layer('managed', { network: { deniedDomains: ['evil.example.com'], deniedLocalPorts: [5432] } }),
    );
    assert.deepEqual(merged.filesystem, {
      allowRead: ['~/.npm', `${HOME}/Code/app`],
      allowWrite: [`${HOME}/Code/app`],
      denyRead: ['/Users'],
      denyWrite: [`${HOME}/Code/app/.env`],
    });
    assert.deepEqual(merged.network, { allowedDomains: ['registry.npmjs.org', 'github.com'], deniedDomains: ['evil.example.com'], deniedLocalPorts: [5432] });
    assert.deepEqual(merged.excludedCommands, ['git status']);
  });

  it('resolves the paths of sockets and credential files too', () => {
    const merged = merge(layer('project', { network: { allowUnixSockets: ['./run/db.sock'] }, credentials: { files: [{ path: './.secrets', mode: 'deny' }] } }));
    assert.deepEqual(merged.network?.allowUnixSockets, [`${HOME}/Code/app/run/db.sock`]);
    assert.deepEqual(merged.credentials?.files, [{ path: `${HOME}/Code/app/.secrets`, mode: 'deny' }]);
  });

  it('takes a single value from the highest layer that sets it', () => {
    const merged = merge(
      layer('user', { enableWeakerNetworkIsolation: true, network: { allowLocalBinding: false } }),
      layer('project', { network: { allowLocalBinding: true } }),
      layer('managed', { enableWeakerNetworkIsolation: false }),
    );
    assert.equal(merged.enableWeakerNetworkIsolation, false);
    assert.equal(merged.network?.allowLocalBinding, true);
  });

  it('takes allowAppleEvents from user and managed settings only, as Claude Code does', () => {
    assert.equal(merge(layer('project', { allowAppleEvents: true }), layer('local', { allowAppleEvents: true })).allowAppleEvents, undefined);
    assert.equal(merge(layer('user', { allowAppleEvents: true })).allowAppleEvents, true);
    assert.equal(merge(layer('user', { allowAppleEvents: true }), layer('managed', { allowAppleEvents: false })).allowAppleEvents, false);
  });

  it("combines the profiles of every layer, the project's included, each path from its layer's start", () => {
    const merged = merge(
      layer('user', { seatbelt: { profiles: ['./seatbelt/git.sb', '~/shared.sb'] } }),
      layer('project', { seatbelt: { profiles: ['.claude/sandbox.sb', '~/shared.sb'] } }),
      layer('local', { seatbelt: { profiles: ['/opt/x.sb'] } }),
    );
    assert.deepEqual(merged.seatbelt, { profiles: [`${HOME}/.claude-personal/seatbelt/git.sb`, '~/shared.sb', `${HOME}/Code/app/.claude/sandbox.sb`, '/opt/x.sb'] });
  });

  it('leaves the layers it was given as they were', () => {
    const user = layer('user', { filesystem: { allowRead: ['notes'] } });
    const before = structuredClone(user);
    merge(user);
    assert.deepEqual(user, before);
  });

  describe("with Claude Code's managed limits", () => {
    const repository = layer('project', {
      excludedCommands: ['make'],
      filesystem: { allowRead: ['.'], allowWrite: ['.'], denyRead: ['./secrets'] },
      network: { allowedDomains: ['example.com'], deniedDomains: ['bad.example.com'], allowUnixSockets: ['/tmp/x.sock'], allowMachLookup: ['com.x'], allowLocalBinding: true },
      enableWeakerNetworkIsolation: true,
      seatbelt: { profiles: ['.claude/sandbox.sb'] },
    });
    const user = layer('user', { filesystem: { allowRead: ['~/.npm'] }, network: { allowedDomains: ['registry.npmjs.org'] } });

    it('counts only managed domains under allowManagedDomainsOnly, and lets no repository loosen the sandbox', () => {
      const merged = merge(user, repository, layer('managed', { network: { allowManagedDomainsOnly: true, allowedDomains: ['github.com'] } }));
      const network = merged.network ?? {};
      assert.deepEqual(network.allowedDomains, ['github.com']);
      assert.deepEqual(network.deniedDomains, ['bad.example.com']);
      assert.equal(network.allowUnixSockets, undefined);
      assert.equal(network.allowMachLookup, undefined);
      assert.equal(network.allowLocalBinding, undefined);
      assert.equal(merged.enableWeakerNetworkIsolation, undefined);
      assert.equal(merged.excludedCommands, undefined);
      assert.equal(merged.seatbelt, undefined);
      assert.deepEqual(merged.filesystem, { allowRead: ['~/.npm'], denyRead: [`${HOME}/Code/app/secrets`] });
    });

    it('lets no repository loosen the sandbox under allowUnsandboxedCommands false either, user settings still counting', () => {
      const merged = merge(user, repository, layer('managed', { allowUnsandboxedCommands: false }));
      const filesystem = merged.filesystem ?? {};
      assert.deepEqual(merged.network?.allowedDomains, ['registry.npmjs.org']);
      assert.deepEqual(filesystem.allowRead, ['~/.npm']);
      assert.deepEqual(filesystem.denyRead, [`${HOME}/Code/app/secrets`]);
    });

    it('counts only managed allowRead under allowManagedReadPathsOnly', () => {
      const merged = merge(user, repository, layer('managed', { filesystem: { allowManagedReadPathsOnly: true, allowRead: ['/opt/tools'] } }));
      const filesystem = merged.filesystem ?? {};
      assert.deepEqual(filesystem.allowRead, ['/opt/tools']);
      assert.deepEqual(filesystem.allowWrite, [`${HOME}/Code/app`]);
    });

    it('takes the locks from managed settings only', () => {
      const merged = merge(user, layer('project', { network: { allowManagedDomainsOnly: true, allowedDomains: ['example.com'] }, allowUnsandboxedCommands: false }));
      assert.deepEqual(merged.network?.allowedDomains, ['registry.npmjs.org', 'example.com']);
    });
  });
});

describe('trustedBy', () => {
  const record = (...paths: string[]) => ({ projects: Object.fromEntries(paths.map(p => [p, { hasTrustDialogAccepted: true }])) });

  it("trusts a repository Claude Code's record trusts by its root", () => {
    assert.equal(trustedBy(record(`${HOME}/Code/app`), `${HOME}/Code/app`, `${HOME}/Code/app`), true);
    assert.equal(trustedBy(record(`${HOME}/Code/other`), `${HOME}/Code/app`, `${HOME}/Code/app`), false);
  });

  it('does not take a trusted folder above a repository for the repository, as Claude Code does not', () => {
    assert.equal(trustedBy(record(`${HOME}/Code`), `${HOME}/Code/app`, `${HOME}/Code/app`), false);
  });

  it('trusts a folder outside a repository by itself or a folder above it', () => {
    assert.equal(trustedBy(record(`${HOME}/Code`), `${HOME}/Code/notes`, null), true);
    assert.equal(trustedBy(record(`${HOME}/Code/notes`), `${HOME}/Code/notes`, null), true);
    assert.equal(trustedBy(record(`${HOME}/Documents`), `${HOME}/Code/notes`, null), false);
  });

  it('trusts nothing without an accepted dialog, or without a record at all', () => {
    assert.equal(trustedBy({ projects: { [`${HOME}/Code/app`]: { hasTrustDialogAccepted: false } } }, `${HOME}/Code/app`, `${HOME}/Code/app`), false);
    for (const nothing of [null, {}, { projects: [] }, 'x']) assert.equal(trustedBy(nothing, `${HOME}/Code/app`, null), false);
  });
});

describe('openReadsWarning', () => {
  it('warns of a configuration without a denyRead, since sandbox-runtime reads everything it is not told to deny', () => {
    const empty: SandboxSettings = { sandbox: {} };
    assert.match(openReadsWarning(empty) ?? '', /no denyRead, so sandboxed commands can read every file this account can read, credentials included/);
  });

  it('names the credential files as still closed, when there are any', () => {
    assert.match(openReadsWarning({ sandbox: { credentials: { files: [{ path: '~/.aws', mode: 'deny' }] } } }) ?? '', /apart from the credential files it names/);
  });

  it('says nothing of one that closes reads somewhere', () => {
    assert.equal(openReadsWarning({ sandbox: { filesystem: { denyRead: ['/Users'] } } }), null);
  });
});

describe('the examples', () => {
  const examples = readdirSync(join(import.meta.dirname, '../examples')).filter(name => name.endsWith('.json'));

  it('are there to check', () => {
    assert.ok(examples.length >= 2, examples.join(', '));
  });

  for (const name of examples) {
    const settings: unknown = JSON.parse(readFileSync(join(import.meta.dirname, '../examples', name), 'utf8'));
    it(`${name} has a sandbox block the sandbox reads`, () => {
      assert.equal(layerProblem(settings), null);
    });
    it(`${name} closes reads alone, from a repository's settings`, () => {
      const merged = mergeLayers([{ scope: 'project', source: name, settings }], bases);
      assert.equal(openReadsWarning(merged), null);
    });
  }
});

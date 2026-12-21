// What the session hook tells the model about the policy, as one line of JSON: where the policy is,
// the developer's settings file and the jobs folder of the session's Claude Code configuration
// folder, the folders closed to reads, the paths commands may write, and, under another
// configuration folder than ~/.claude, ~/.claude, which is closed then, the home folder shortened
// to ~. It reads the policy as the helper does, the developer's own entries included, so that the
// text follows the policy rather than repeating it. A configuration folder the sandbox must not take
// settings from fails it, with the reason on stderr.
//
//     node describe.ts

import { homedir } from 'node:os';
import { join } from 'node:path';
import { configDir, policyFile, readPolicy, userSettingsFile } from './host.ts';

const home = homedir();
const short = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
const dir = configDir();
const defaultDir = join(home, '.claude');
const fs = readPolicy(dir).sandbox?.filesystem ?? {};
process.stdout.write(
  `${JSON.stringify({
    policy: short(policyFile()),
    settings: short(userSettingsFile(dir)),
    jobs: short(join(dir, 'jobs')),
    denyRead: (fs.denyRead ?? []).map(short),
    allowWrite: (fs.allowWrite ?? []).map(short),
    ...(dir === defaultDir ? {} : { closedDefault: short(defaultDir) }),
  })}\n`,
);

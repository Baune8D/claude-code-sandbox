// What the session hook tells the model about the sandbox, as one line of JSON, for the project of
// the folder the hook runs in: where the configuration comes from, the user's settings file and the
// jobs folder of the session's Claude Code configuration folder, the folders closed to reads, the
// paths commands may write, and, under another configuration folder than ~/.claude, ~/.claude, which
// is closed then; or why the sandbox refuses commands, when it does. Paths have the home folder
// shortened to ~. It reads the configuration as the helper does, so that the text follows it.
//
//     node describe.ts

import { homedir } from 'node:os';
import { join } from 'node:path';
import { configDir, projectOf, readSettings, userSettingsFile } from './host.ts';

const home = homedir();
const short = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
const dir = configDir();
const defaultDir = join(home, '.claude');
const project = projectOf(process.cwd());
const effective = readSettings(dir, project);
const fs = effective.settings.sandbox?.filesystem ?? {};
process.stdout.write(
  `${JSON.stringify({
    project: short(project),
    sources: effective.sources.map(source => short(source.file)),
    settings: short(userSettingsFile(dir)),
    jobs: short(join(dir, 'jobs')),
    denyRead: (fs.denyRead ?? []).map(short),
    allowWrite: (fs.allowWrite ?? []).map(short),
    presets: effective.settings.sandbox?.seatbelt?.presets ?? [],
    appleEvents: effective.settings.sandbox?.allowAppleEvents === true,
    ...(dir === defaultDir ? {} : { closedDefault: short(defaultDir) }),
    ...(effective.problem ? { problem: effective.problem } : {}),
    ...(effective.warnings.length > 0 ? { warnings: effective.warnings } : {}),
  })}\n`,
);

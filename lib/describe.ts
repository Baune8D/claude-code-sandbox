// What the session hook tells the model about the sandbox, as one line of JSON, for the project of
// the folder the hook runs in: where the configuration comes from, the user's settings file and
// configuration folder, which the sandbox opens for Claude Code's own features, the folders closed to
// reads and the paths commands may write; why the sandbox refuses commands, when it
// does; and its warnings. Paths have the home folder shortened to ~. It reads the configuration as the helper does, so that the text follows it.
//
//     node describe.ts

import { homedir } from 'node:os';
import { configDir, projectOf, readSettings, userSettingsFile } from './host.ts';

const home = homedir();
const short = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
const dir = configDir();
const project = projectOf(process.cwd());
const effective = readSettings(dir, project);
const fs = effective.settings.sandbox?.filesystem ?? {};
process.stdout.write(
  `${JSON.stringify({
    project: short(project),
    sources: effective.sources.map(source => short(source.file)),
    settings: short(userSettingsFile(dir)),
    configDir: short(dir),
    denyRead: (fs.denyRead ?? []).map(short),
    allowWrite: [...new Set([...effective.folders, ...(fs.allowWrite ?? [])])].map(short),
    profiles: effective.profiles.map(profile => short(profile.path)),
    appleEvents: effective.settings.sandbox?.allowAppleEvents === true,
    ...(effective.problem ? { problem: effective.problem } : {}),
    ...(effective.warnings.length > 0 ? { warnings: effective.warnings } : {}),
  })}\n`,
);

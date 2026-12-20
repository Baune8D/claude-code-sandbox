// What the session hook tells the model about the policy, as one line of JSON: where the policy is,
// the folders closed to reads, and the paths commands may write, the home folder shortened to ~. It
// reads the policy as the helper does, the developer's own entries included, so that the text
// follows the policy rather than repeating it.
//
//     node describe.ts

import { homedir } from 'node:os';
import { policyFile, readPolicy } from './host.ts';

const home = homedir();
const short = (p: string) => (p === home || p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);
const fs = readPolicy().sandbox?.filesystem ?? {};
process.stdout.write(`${JSON.stringify({ policy: short(policyFile()), denyRead: (fs.denyRead ?? []).map(short), allowWrite: (fs.allowWrite ?? []).map(short) })}\n`);

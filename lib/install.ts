// Where this copy of the sandbox lies, and whether it is an installed one.

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const INSTALLED = existsSync(join(ROOT, 'INSTALLED'));

// The test suites move what the sandbox reads, through variables an installed copy ignores, since a
// repository's settings could set them too.
export const testing = (name: string): string | undefined => (INSTALLED ? undefined : process.env[name] || undefined);

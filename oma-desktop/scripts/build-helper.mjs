// Compiles helper/main.ts with the oma-cli modules it uses into one program: resources/helper/oma-helper. Needs Bun, which only
// the build computer has. `bun install` in ../oma-cli first.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..'), out = join(root, 'resources', 'helper');
mkdirSync(out, { recursive: true });
const built = spawnSync('bun', ['build', '--compile', '--no-compile-autoload-dotenv', '--no-compile-autoload-bunfig', join(root, 'helper', 'main.ts'),
  '--outfile', join(out, process.platform === 'win32' ? 'oma-helper.exe' : 'oma-helper')], { stdio: 'inherit', cwd: root });
process.exit(built.status ?? 1);

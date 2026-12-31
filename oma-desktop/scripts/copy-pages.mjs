// The app's own two pages, with the Console's font and logo.
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..'), shared = join(root, '..', 'oma-console', 'public'), to = join(root, 'dist', 'pages');
for (const name of readdirSync(join(root, 'src', 'pages'))) if (!name.endsWith('.ts')) copyFileSync(join(root, 'src', 'pages', name), join(to, name));
copyFileSync(join(shared, 'design-system', 'objects', 'oma-logo.webp'), join(to, 'oma-logo.webp'));
copyFileSync(join(shared, 'fonts', 'figtree-latin.woff2'), join(to, 'figtree-latin.woff2'));

// Copy Excalidraw's fonts into public/ so the app never fetches them from a CDN.
// (The package's exports map hides its files from require.resolve, so use the node_modules link.)
import fs from 'node:fs';
import path from 'node:path';

const webDir = path.join(import.meta.dirname, '..');
const src = path.join(fs.realpathSync(path.join(webDir, 'node_modules', '@excalidraw', 'excalidraw')), 'dist', 'prod', 'fonts');
const dest = path.join(webDir, 'public', 'fonts');
if (!fs.existsSync(path.join(dest, 'Excalifont'))) {
  fs.cpSync(src, dest, { recursive: true });
  console.log(`copied Excalidraw fonts to ${dest}`);
}

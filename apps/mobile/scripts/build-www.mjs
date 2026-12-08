// Copies the web app (apps/web/public) into ./www for Capacitor. Skips backups, logs, sql and dotfiles.
import { cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const here = fileURLToPath(new URL('..', import.meta.url));
const src = join(here, '../web/public'), out = join(here, 'www');
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
cpSync(src, out, { recursive: true, filter: (p) => !/(^|\/)\.|\.(bak|orig|log|map|sql)([.\-_]|$)|\.bak|sandbox-shopper|fixture-catalog/i.test(p) });
// The native app has no same-origin API. Set the API address in www/onenest-config.js (must be HTTPS).
writeFileSync(join(out, 'onenest-config.js'), "window.ONENEST_API_BASE = '';\n");
console.log('www ready');

// Windows-friendly launcher (also works on Mac/Linux). Plain Node, no extra packages.
// Run through start.bat. Reads start-config.json next to it.
'use strict';
const fs = require('fs'), path = require('path'), net = require('net'), cp = require('child_process'), readline = require('readline');
const ROOT = __dirname, WIN = process.platform === 'win32';
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'start-config.json'), 'utf8'));
const LOG = path.join(ROOT, 'start-log.txt');
try { fs.writeFileSync(LOG, 'Start ' + new Date().toISOString() + ' node ' + process.version + ' ' + process.platform + '\nFolder: ' + ROOT + '\n'); } catch (e) {}
const logf = t => { try { fs.appendFileSync(LOG, t.endsWith('\n') ? t : t + '\n'); } catch (e) {} };
const say = (...a) => { console.log(...a); logf(a.join(' ')); };
process.on('uncaughtException', e => { say('[UNEXPECTED ERROR] ' + (e && e.stack || e)); pause(1); });
function pause(code) { // keep the window open so the user can read the message
  if (!process.stdin.isTTY) process.exit(code);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  rl.question('\nPress Enter to close this window (e2fel el-shebak: Enter)... ', () => { rl.close(); process.exit(code); });
}
function fail(msg) { say('\n[ERROR] ' + msg); say('Error log file (send it to us): ' + LOG); pause(1); }
say('===== ' + cfg.name + ' =====');
say('STEP 1/4: Checking Node.js ... version ' + process.versions.node + ' OK');
// 1. Running from inside the zip? (Windows opens zips like folders; files are only a temp copy)
if (/[\\\/](Temp|Temp\d)[\\\/]/i.test(ROOT) || /Temp1_/i.test(ROOT)) return fail('This file is running from inside the zip. Right-click the zip, choose Extract All, open the new folder, then run the start file from there. (Fok el-zip el-awel.)');
// 2. Node version
const need = cfg.minNode || [22, 5];
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < need[0] || (maj === need[0] && min < need[1])) return fail('Your Node.js ' + process.versions.node + ' is too old. Need ' + need.join('.') + ' or newer. Install the LTS version from https://nodejs.org then run this file again.');
say('STEP 2/4: Checking packages');
// 3. npm install on first run
if (cfg.install && !fs.existsSync(path.join(ROOT, 'node_modules'))) {
  say('FIRST RUN: installing packages. Please wait 1 to 5 minutes, internet needed. Do not close this window. (Awel mara: estanna men 1 le 5 de2ayee2.)');
  const r = cp.spawnSync(WIN ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: ROOT, encoding: 'utf8', shell: WIN, maxBuffer: 64 * 1024 * 1024 });
  const out = (r.stdout || '') + (r.stderr || '') + (r.error ? '\n' + r.error.message : ''); console.log(out); logf(out);
  if (r.status !== 0) return fail('npm install failed (internet or packages). Send us a screenshot of this window. If the error mentions gyp or Visual Studio, tell us.');
}
// 4. free port
const tryPort = p => new Promise(ok => { const s = net.createServer(); s.once('error', () => ok(false)); s.once('listening', () => s.close(() => ok(true))); s.listen(p, '127.0.0.1'); });
(async () => {
  say('STEP 3/4: Choosing a free port');
  let port = cfg.port, tries = 0;
  while (!(await tryPort(port)) && tries < 30) { port++; tries++; }
  if (tries >= 30) return fail('No free port from ' + cfg.port + ' to ' + port + '. Close other programs and try again.');
  if (port !== cfg.port) say('Port ' + cfg.port + ' is busy (maybe the program is already open in another window). Using port ' + port + ' instead.');
  const url = 'http://localhost:' + port + (cfg.path || '/');
  const env = { ...process.env, PORT: String(port), ...(cfg.env || {}) };
  if (cfg.pgPort) { let pp = cfg.pgPort, k = 0; while (!(await tryPort(pp)) && k < 30) { pp++; k++; } env.PG_PORT = String(pp); if (pp !== cfg.pgPort) say('Database port ' + cfg.pgPort + ' is busy, using ' + pp + '.'); }
  say('STARTING the program. Keep this window open while you use it. To stop: close this window. (Sib el-shebak maftoo7.)');
  say('Address: ' + url);
  const child = cp.spawn(cfg.cmd[0] === 'node' ? process.execPath : cfg.cmd[0], cfg.cmd.slice(1), { cwd: path.join(ROOT, cfg.cwd || '.'), env, stdio: ['inherit', 'pipe', 'pipe'], shell: WIN && cfg.cmd[0] !== 'node' });
  const tee = t => d => { t.write(d); logf(String(d)); }; child.stdout.on('data', tee(process.stdout)); child.stderr.on('data', tee(process.stderr));
  child.on('error', e => fail('Could not start the program: ' + e.message));
  child.on('exit', code => { say('\n[STOPPED] The program stopped (code ' + code + '). If there is an error above, send us a screenshot and start-log.txt.'); pause(code || 0); });
  const up = () => new Promise(ok => { const c = net.connect(port, '127.0.0.1'); c.once('connect', () => { c.destroy(); ok(true); }); c.once('error', () => ok(false)); });
  (async () => { for (let i = 0; i < 90; i++) { await new Promise(r => setTimeout(r, 1000)); if (await up()) { say('STEP 4/4: Program is running. Opening the browser at ' + url + ' (if it does not open, copy this address into your browser).'); try { if (WIN) cp.spawn('cmd.exe', ['/c', 'start', '', url], { stdio: 'ignore', detached: true }).unref(); else cp.spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch (e) { say('Could not open the browser: ' + e.message); } return; } } say('No answer after 90 seconds. Read the messages above and send us start-log.txt.'); })();
})();

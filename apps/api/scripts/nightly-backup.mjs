// Same backup implementation as manual invocation. Enabled only by operator setup.
import {backupCurrent, prepareOutput, syncDirectory} from './current-backup.mjs';
import {lstat, realpath, writeFile, rename, mkdir, rm, open} from 'node:fs/promises';
import {join, isAbsolute, resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
let lock, temp;
import {spawn} from 'node:child_process';
try {
  const output = process.env.ONENEST_BACKUP_OUTPUT, copy = process.env.ONENEST_BACKUP_OFFSITE_COPY;
  if (!output || !isAbsolute(output) || !copy || !isAbsolute(copy)) throw new Error('Nightly setup requires absolute output directory and operator-provided off-server copy executable');
  // Check the executable AND its ancestry. A writable parent permits replacing
  // a supposedly read-only executable. Trust only root or this operator UID.
  if (await realpath(copy) !== copy) throw new Error('Copy executable must have no symlink ancestry');
  for (let path = copy;; path = resolve(path, '..')) {
    const st = await lstat(path);
    if ((st.uid !== 0 && st.uid !== process.getuid()) || (st.mode & 0o022) || st.isSymbolicLink()) throw new Error('Copy executable path must be owned by root/operator and not group/world writable');
    if (path === copy && (!st.isFile() || !(st.mode & 0o100))) throw new Error('Copy program must be executable');
    if (resolve(path, '..') === path) break;
  }
  const directory = await prepareOutput(output);
  lock = join(directory, '.onenest-nightly.lock');
  await mkdir(lock, {mode: 0o700}).catch(() => { lock = null; throw new Error('Nightly locked; another run or stale lock needs operator review'); });
  const result = await backupCurrent(output);
  // No shell parsing. Operator executable must upload AND verify remotely before exit 0.
  await new Promise((yes, no) => {
    const p = spawn(copy, [result.path, result.sha256], {stdio: 'ignore', timeout: 1800000});
    p.on('error', () => no(new Error('Off-server copy failed; local encrypted backup retained')));
    p.on('close', code => code === 0 ? yes() : no(new Error('Off-server copy/verification failed; local encrypted backup retained')));
  });
  const stamp = {finishedAt: new Date().toISOString(), localArchive: result.path, sha256: result.sha256, sourceRevision: result.sourceRevision, offsite: 'operator copy executable returned success; verify its implementation before enabling'};
  temp = join(output, '.last-nightly-success-' + randomBytes(6).toString('hex') + '.tmp');
  await writeFile(temp, JSON.stringify(stamp, null, 2), {mode: 0o600, flag: 'wx'});
  const stampFile = await open(temp, 'r'); try { await stampFile.sync(); } finally { await stampFile.close(); }
  await rename(temp, join(output, 'last-nightly-success.json'));
  temp = null; await syncDirectory(output);
  console.log(JSON.stringify(stamp));
} catch (e) { console.error(e.message); process.exitCode = 1; }
finally { if (temp) await rm(temp, {force: true}); if (lock) await rm(lock, {recursive: true, force: true}); }

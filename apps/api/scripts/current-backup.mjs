// Operator-only current-data backup. No application HTTP endpoint, scheduler or network copy.
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, rm, readFile, writeFile, chmod, stat, lstat, readdir, realpath, open, rename} from 'node:fs/promises';
import {join, resolve, relative, isAbsolute} from 'node:path';
import {randomBytes, scryptSync, createCipheriv, createDecipheriv, createHash} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const MAGIC = Buffer.from('ONBK1');

// Never print utility stderr: connection errors can contain credentials or private paths.
function command(bin, args, env = process.env) {
  return new Promise((yes, no) => {
    const p = spawn(bin, args, {env, stdio: ['ignore', 'pipe', 'pipe']});
    let stdout = ''; p.stdout.on('data', c => { if (stdout.length < 20000) stdout += c; });
    p.stderr.resume();
    p.on('error', () => no(new Error('Required backup utility unavailable')));
    p.on('close', code => code === 0 ? yes(stdout.trim()) : no(new Error('Backup utility failed; inspect configuration privately. No complete backup created.')));
  });
}
function inside(path, dir) { const r = relative(dir, path); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); }
async function key() {
  const path = process.env.ONENEST_BACKUP_KEY_FILE;
  if (!path) throw new Error('Set ONENEST_BACKUP_KEY_FILE to a private local key file, never a command-line secret');
  const st = await lstat(path);
  if (!st.isFile() || (st.mode & 0o077)) throw new Error('Backup key must be a private regular file (chmod 600), not a symlink');
  const bytes = await readFile(path);
  if (bytes.length < 32 || bytes.length > 4096) throw new Error('Backup key file must contain 32 to 4096 bytes');
  return {bytes, path: await realpath(path)};
}
async function hash(path) {
  const h = createHash('sha256'); for await (const c of createReadStream(path)) h.update(c); return h.digest('hex');
}
function dbEnv() {
  const env = {...process.env};
  if (env.DATABASE_URL) {
    const u = new URL(env.DATABASE_URL);
    if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new Error('PostgreSQL URL required');
    const supported = new Map([['sslmode', 'PGSSLMODE'], ['sslrootcert', 'PGSSLROOTCERT'], ['sslcert', 'PGSSLCERT'], ['sslkey', 'PGSSLKEY'], ['channel_binding', 'PGCHANNELBINDING']]);
    for (const [k, v] of u.searchParams) {
      if (!supported.has(k)) throw new Error('Unsupported DATABASE_URL option; use explicit PostgreSQL environment variables instead');
      env[supported.get(k)] = v;
    }
    env.PGHOST = u.hostname; env.PGPORT = u.port || '5432';
    env.PGUSER = decodeURIComponent(u.username); env.PGPASSWORD = decodeURIComponent(u.password);
    env.PGDATABASE = decodeURIComponent(u.pathname.slice(1));
  } else {
    env.PGHOST ||= '127.0.0.1'; env.PGPORT = env.PG_PORT || env.PGPORT || '5433';
    env.PGUSER ||= 'wakeel'; env.PGDATABASE ||= 'wakeel';
  }
  delete env.DATABASE_URL;
  if (!env.PGPASSWORD && !env.PGPASSFILE) throw new Error('Set PGPASSFILE (preferred) or PGPASSWORD locally for the running database');
  env.PGCONNECT_TIMEOUT ||= '15';
  return env;
}
async function checkFiles(path) {
  const st = await lstat(path);
  if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory())) throw new Error('Upload tree must contain only regular files/directories, no symlinks or devices');
  if (st.isDirectory()) for (const name of await readdir(path)) await checkFiles(join(path, name));
}

export async function syncDirectory(path) { const d = await open(path, 'r'); try { await d.sync(); } finally { await d.close(); } }

export async function prepareOutput(output) {
    const parent = resolve(output);
    // Resolve existing ancestors before creating anything. Modes cannot protect a
    // same-user web server from serving a file under its own static root.
    async function canonicalFuture(path) {
      try { return await realpath(path); } catch (e) {
        if (e.code !== 'ENOENT') throw e;
        const up = resolve(path, '..');
        if (up === path) throw e;
        return join(await canonicalFuture(up), relative(up, path));
      }
    }
    const canonicalParent = await canonicalFuture(parent);
    const checkout = await realpath(root);
    const configuredRoots = (process.env.ONENEST_BACKUP_WEB_ROOTS || '').split(':').filter(Boolean);
    if (configuredRoots.some(x => !isAbsolute(x))) throw new Error('Configured web roots must be absolute paths');
    const protectedRoots = [checkout, '/var/www', '/srv/www', '/usr/share/nginx/html', ...configuredRoots];
    for (const path of protectedRoots) {
      if (inside(canonicalParent, await canonicalFuture(path))) throw new Error('Backup output must be outside the checkout and all web roots');
    }
    if (canonicalParent !== parent) throw new Error('Output must not have symlink ancestry');
    await mkdir(parent, {recursive: true, mode: 0o700});
    const st = await lstat(parent);
    if (!st.isDirectory() || (st.mode & 0o077)) throw new Error('Output directory must be private (chmod 700), not a symlink');
    if (await realpath(parent) !== parent) throw new Error('Output must use its real path and must not contain the backup key');
    return parent;
}

export async function backupCurrent(output) {
  const secret = await key();
  let work, lock, partial;
  try {
    const parent = await prepareOutput(output);
    const checkout = await realpath(root);
    if (inside(secret.path, parent)) throw new Error('Output must not contain the backup key');
    lock = join(parent, '.onenest-backup.lock');
    await mkdir(lock, {mode: 0o700}).catch(() => { lock = null; throw new Error('Backup locked; another run or stale lock needs operator review'); });
    await writeFile(join(lock, 'pid'), String(process.pid), {mode: 0o600});
    // Fail instead of labeling an archive with a version different from the running checkout.
    if (await command('git', ['-C', root, 'status', '--porcelain', '--untracked-files=no'])) throw new Error('Commit tracked source changes before backing up; source must match its version');
    const revision = await command('git', ['-C', root, 'rev-parse', 'HEAD']);
    const uploads = process.env.ONENEST_BACKUP_UPLOADS;
    if (!uploads) throw new Error('Explicit ONENEST_BACKUP_UPLOADS=none or an absolute uploads directory is required');
    let uploadPath;
    if (uploads !== 'none') {
      if (!isAbsolute(uploads) || process.env.ONENEST_BACKUP_QUIESCED !== 'yes') throw new Error('File+database backup requires absolute uploads path and ONENEST_BACKUP_QUIESCED=yes after stopping all writers');
      uploadPath = await realpath(uploads);
      if (inside(checkout, uploadPath) || inside(uploadPath, checkout)) throw new Error('Uploads must not contain or reside inside the checkout');
      if (uploadPath !== resolve(uploads) || !(await stat(uploadPath)).isDirectory()) throw new Error('Uploads must be a real directory, not a symlink');
      if (inside(secret.path, uploadPath) || inside(parent, uploadPath) || inside(uploadPath, parent)) throw new Error('Uploads, key and output must not overlap');
      await checkFiles(uploadPath);
    }
    if (inside(secret.path, root)) throw new Error('Store the backup key outside the project checkout');
    work = await mkdtemp(join(parent, '.onenest-work-')); await chmod(work, 0o700);
    const startedAt = new Date().toISOString();
    await command(process.env.PG_DUMP_BIN || 'pg_dump', ['--format=custom', '--no-owner', '--file', join(work, 'database.dump')], dbEnv());
    await command('git', ['-C', root, 'archive', '--format=tar.gz', '--output', join(work, 'source.tar.gz'), 'HEAD']);
    const hashes = {database: await hash(join(work, 'database.dump')), source: await hash(join(work, 'source.tar.gz'))};
    const members = ['database.dump', 'source.tar.gz', 'manifest.json'];
    if (uploadPath) {
      await command('tar', ['-czf', join(work, 'uploads.tar.gz'), '-C', uploadPath, '.']);
      hashes.uploads = await hash(join(work, 'uploads.tar.gz')); members.push('uploads.tar.gz');
    }
    const manifest = {
      format: 'onenest-current-backup-v1', startedAt, snapshotFinishedAt: new Date().toISOString(), sourceRevision: revision,
      database: 'full database: every tenant, customer, order, conversation, ledger, auth/session row, settings and internal signing/encryption keys',
      encrypted: 'AES-256-GCM; scrypt N=16384 r=8 p=1; random salt/nonce; ONBK1+salt16+iv12+ciphertext+tag16',
      source: 'tracked committed HEAD only, not complete Git history; keep release bundles separately',
      uploads: uploadPath ? 'uploads.tar.gz; writers declared stopped by operator' : 'explicit none; no local upload store in current application',
      postRestoreRequired: 'Before runtime traffic: provision isolated fixture role before pg_restore, finalize exact fixture ownership/ACL/FORCE-RLS after restore, run real runtime owner/member/forged/revoked/direct-table/helper/SETROLE checks. See docs/current-data-backup.md.',
      excludes: ['database cluster roles/passwords', 'external environment and TLS files', 'external provider state', 'untracked files and dependency installations', 'remote object storage'], hashes
    };
    await writeFile(join(work, 'manifest.json'), JSON.stringify(manifest, null, 2), {mode: 0o600});
    await command('tar', ['-czf', join(work, 'payload.tar.gz'), '-C', work, ...members]);
    const salt = randomBytes(16), iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', scryptSync(secret.bytes, salt, 32), iv);
    const dest = join(parent, 'onenest-' + Date.now() + '-' + randomBytes(4).toString('hex') + '.onbackup');
    partial = dest + '.partial';
    const out = createWriteStream(partial, {flags: 'wx', mode: 0o600});
    out.write(Buffer.concat([MAGIC, salt, iv]));
    await pipeline(createReadStream(join(work, 'payload.tar.gz')), cipher, out);
    const f = await open(partial, 'a');
    try { await f.write(cipher.getAuthTag()); await f.sync(); } finally { await f.close(); }
    await rename(partial, dest); partial = null;
    await syncDirectory(parent);
    return {path: dest, sha256: await hash(dest), encrypted: true, containsSensitiveData: true, sourceRevision: revision};
  } finally {
    secret.bytes.fill(0);
    if (partial) await rm(partial, {force: true});
    if (work) await rm(work, {recursive: true, force: true});
    if (lock) await rm(lock, {recursive: true, force: true});
  }
}

export async function decryptBackup(input, output) {
  const secret = await key(); let made = false;
  const dir = resolve(output), dest = join(dir, 'payload.tar.gz');
  try {
    await mkdir(dir, {mode: 0o700}); made = true; // Never reuse an existing directory or overwrite its files.
    const f = await open(input, 'r'); let head, tag, size;
    try {
      size = (await f.stat()).size;
      if (size < 49) throw new Error('Invalid backup');
      head = Buffer.alloc(33); tag = Buffer.alloc(16);
      await f.read(head, 0, 33, 0); await f.read(tag, 0, 16, size - 16);
    } finally { await f.close(); }
    if (!head.subarray(0, 5).equals(MAGIC)) throw new Error('Invalid backup format');
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(secret.bytes, head.subarray(5, 21), 32), head.subarray(21, 33));
    decipher.setAuthTag(tag);
    try {
      await pipeline(createReadStream(input, {start: 33, end: size - 17}), decipher, createWriteStream(dest, {flags: 'wx', mode: 0o600}));
    } catch { throw new Error('Backup authentication failed; wrong key or damaged file'); }
    return {path: dest, sensitive: true, next: 'Extract only in this private directory. Restore to a NEW isolated database. See docs/current-data-backup.md'};
  } catch (e) {
    if (made) await rm(dir, {recursive: true, force: true});
    throw e;
  } finally { secret.bytes.fill(0); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [mode, a, b] = process.argv.slice(2);
    if (mode === 'create' && a && !b) console.log(JSON.stringify(await backupCurrent(a)));
    else if (mode === 'decrypt' && a && b) console.log(JSON.stringify(await decryptBackup(a, b)));
    else throw new Error('Usage: current-backup.mjs create <private-directory> | decrypt <backup.onbackup> <NEW-private-directory>');
  } catch (e) { console.error(e.message); process.exitCode = 1; }
}

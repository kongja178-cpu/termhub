import { app, BrowserWindow, ipcMain, dialog, safeStorage, shell, Menu } from 'electron';
import { Client, SFTPWrapper } from 'ssh2';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawn, ChildProcess } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import type { Session, OpenResult, FileEntry, Settings, Credential } from './shared';
import { startControlServer, createMethods, clean } from './control';
import { initAssistant } from './assistant';
import { parseTunnels } from './tunnels';
import { withGcloudShim } from './gcloud-shim';
let activeConn: string | null = null; // tab the user is looking at (for the assistant's "this device")
ipcMain.on('ui:active', (_e, id: string | null) => { activeConn = id; });
import { findMobaIni, parseMobaIni } from './moba-import';
import { findSecureCrtDir, parseSecureCrtDir } from './securecrt-import';

// Portable mode: a file named "portable" next to the app keeps all data in ./data (USB-stick friendly).
// Packaged: the folder holding TermHub.exe (or the portable .exe's own folder); dev: the project folder.
const APP_DIR = app.isPackaged ? (process.env.PORTABLE_EXECUTABLE_DIR || path.dirname(process.execPath)) : app.getAppPath();
const PORTABLE = fs.existsSync(path.join(APP_DIR, 'portable'));
if (PORTABLE) app.setPath('userData', path.join(APP_DIR, 'data'));
if (process.env.TERMHUB_USER_DATA) app.setPath('userData', process.env.TERMHUB_USER_DATA); // isolated profile (QA)
// One instance per data folder: two instances would overwrite each other's sessions.json / control.json.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
let win: BrowserWindow | null = null;
// the window (or its renderer) may already be gone while sessions are still emitting data during shutdown
const send = (ch: string, ...a: unknown[]) => { if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send(ch, ...a); };

// ---------- JSON files: atomic writes; a damaged file is kept aside and never silently overwritten ----------
const damaged = new Set<string>();
function readJson<T>(file: string, fallback: T): T {
  let txt: string;
  try { txt = fs.readFileSync(file, 'utf8'); }
  catch (e: any) { if (e?.code !== 'ENOENT') damaged.add(file); return fallback; } // locked/unreadable: a later write must not wipe it
  try { const v = JSON.parse(txt) as T; damaged.delete(file); return v; }
  catch {
    if (!damaged.has(file)) { damaged.add(file); try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* best effort */ } }
    return fallback;
  }
}
function writeJson(file: string, v: unknown) {
  if (damaged.has(file)) throw new Error(`${path.basename(file)} could not be read (damaged or locked), so it was not overwritten. A copy may be saved next to it as ${path.basename(file)}.corrupt-*. Fix or remove the file, then try again.`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2)); fs.renameSync(tmp, file);
}

// ---------- app settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const defaultLogDir = () => (PORTABLE ? path.join(app.getPath('userData'), 'logs') : path.join(app.getPath('documents'), 'TermHub', 'logs'));
export function readSettings(): Settings {
  const j = readJson<Partial<Settings>>(settingsFile(), {});
  return { autoLog: j.autoLog ?? false, logDir: j.logDir || defaultLogDir(), highlight: j.highlight ?? true, snippets: j.snippets ?? [] };
}
const writeSettings = (s: Settings) => writeJson(settingsFile(), s);
ipcMain.handle('settings:get', () => ({ ...readSettings(), portable: PORTABLE, dataDir: app.getPath('userData') }));
ipcMain.handle('settings:set', (_e, p: Partial<Settings>) => { const s = { ...readSettings(), ...p }; writeSettings(s); return s; });
ipcMain.handle('settings:pickLogDir', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'], defaultPath: readSettings().logDir });
  return r.canceled ? null : r.filePaths[0];
});

// ---------- session logging (ANSI-stripped, timestamped, like MobaXterm's session logs) ----------
const logs = new Map<string, { stream: fs.WriteStream; file: string }>();
const stamp = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}_${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
export function startLog(id: string): string | null {
  if (logs.has(id)) return logs.get(id)!.file;
  const m = metas.get(id); if (!m) return null;
  const dir = readSettings().logDir; fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${m.name.replace(/[^\w.@-]+/g, '_').slice(0, 80)}_${stamp()}.log`);
  const stream = fs.createWriteStream(file, { flags: 'a' });
  stream.on('error', () => stopLog(id)); // disk full / folder gone: stop logging, never crash the app
  stream.write(clean(m.log)); // include what was already on screen
  logs.set(id, { stream, file });
  return file;
}
export function stopLog(id: string) { const l = logs.get(id); if (l) { l.stream.end(); logs.delete(id); } }
ipcMain.handle('conn:log', (_e, id: string, on: boolean) => { if (on) return { on: true, file: startLog(id) }; stopLog(id); return { on: false, file: null }; });
ipcMain.handle('conn:logState', (_e, id: string) => ({ on: logs.has(id), file: logs.get(id)?.file ?? null }));

// ---------- session store (credentials encrypted with OS keystore via safeStorage) ----------
const storeFile = () => path.join(app.getPath('userData'), 'sessions.json');
const enc = (v?: string) => {
  if (!v) return undefined;
  if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption (Windows DPAPI / macOS Keychain) is not available, so the password was not saved. It is never stored in plain text.');
  return 'enc:' + safeStorage.encryptString(v).toString('base64');
};
const dec = (v?: string) => {
  if (!v) return undefined;
  // data from another PC/Windows user can't be decrypted: treat it as "no saved secret" so the user is asked again
  try { if (v.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')); } catch { /* not decryptable here */ }
  return undefined;
};
const readStore = (): Session[] => readJson<Session[]>(storeFile(), []);
const writeStore = (s: Session[]) => writeJson(storeFile(), s);

ipcMain.handle('sessions:list', () => readStore().map(s => ({ ...s, password: undefined, passphrase: undefined, hasPassword: !!s.password })));
ipcMain.handle('sessions:save', (_e, s: Session) => {
  const all = readStore();
  const i = all.findIndex(x => x.id === s.id);
  const prev = i >= 0 ? all[i] : undefined;
  const rec: Session = { ...s, id: s.id || randomUUID(),
    password: s.password ? enc(s.password) : prev?.password,
    passphrase: s.passphrase ? enc(s.passphrase) : prev?.passphrase };
  if (i >= 0) all[i] = rec; else all.push(rec);
  writeStore(all);
  return rec.id;
});
ipcMain.handle('sessions:delete', (_e, id: string) => { writeStore(readStore().filter(s => s.id !== id)); });

// ---------- shared credentials (one username/password used by many sessions) ----------
const credFile = () => path.join(app.getPath('userData'), 'credentials.json');
const readCreds = (): Credential[] => readJson<Credential[]>(credFile(), []);
const writeCreds = (c: Credential[]) => writeJson(credFile(), c);
export const credsPublic = () => {
  const use = new Map<string, number>(); for (const s of readStore()) if (s.credentialId) use.set(s.credentialId, (use.get(s.credentialId) || 0) + 1);
  return readCreds().map(c => ({ id: c.id, name: c.name, username: c.username, hasPassword: !!c.password, sessions: use.get(c.id) || 0 }));
};
ipcMain.handle('creds:list', () => credsPublic());
ipcMain.handle('creds:save', (_e, c: Partial<Credential> & { name: string }) => {
  const all = readCreds(); const i = c.id ? all.findIndex(x => x.id === c.id) : -1;
  const prev = i >= 0 ? all[i] : undefined;
  const rec: Credential = { ...prev, id: prev?.id ?? randomUUID(), name: c.name, username: c.username ?? prev?.username,
    password: c.password ? enc(c.password) : prev?.password };
  if (i >= 0) all[i] = rec; else all.push(rec);
  writeCreds(all); return rec.id;
});
ipcMain.handle('creds:delete', (_e, id: string) => {
  writeCreds(readCreds().filter(c => c.id !== id));
  writeStore(readStore().map(s => (s.credentialId === id ? { ...s, credentialId: undefined } : s)));
});
export const serialList = async (): Promise<{ path: string; manufacturer?: string; friendlyName?: string; vendorId?: string; productId?: string }[]> => {
  try { const { SerialPort } = require('serialport'); return (await SerialPort.list()).map((p: any) => ({ path: p.path, manufacturer: p.manufacturer, friendlyName: p.friendlyName, vendorId: p.vendorId, productId: p.productId })); } catch { return []; }
};
ipcMain.handle('serial:list', async () => (await serialList()).map(p => p.path));

// ---------- MobaXterm import ----------
export function importMoba(file?: string): { file: string | null; added: number; updated: number; skipped: { name: string; reason: string }[]; byKind: Record<string, number> } {
  const f = file || findMobaIni()[0];
  if (!f) return { file: null, added: 0, updated: 0, skipped: [], byKind: {} };
  const rep = parseMobaIni(f);
  // MobaXterm "[Name]" usernames → shared TermHub credentials (username only; passwords are asked once on first use)
  const creds = readCreds(); const credIdByName = new Map<string, string>();
  for (const [name, username] of Object.entries(rep.credentialUsers)) {
    let c = creds.find(x => x.name === name);
    if (!c) { c = { id: randomUUID(), name, username, importedFrom: 'mobaxterm' }; creds.push(c); }
    else if (!c.username && username) c.username = username;
    credIdByName.set(name, c.id);
  }
  writeCreds(creds);
  const sessions = rep.imported.map(({ credRef, ...imp }) => ({ ...imp, ...(credRef ? { username: undefined, credentialId: credIdByName.get(credRef) } : {}) }) as Session);
  const { added, updated, byKind } = mergeImported(sessions);
  return { file: f, added, updated, skipped: rep.skipped, byKind };
}
function mergeImported(sessions: Session[]): { added: number; updated: number; byKind: Record<string, number> } {
  const all = readStore(); let added = 0, updated = 0; const byKind: Record<string, number> = {};
  for (const s0 of sessions) {
    const s = Object.fromEntries(Object.entries(s0).filter(([, v]) => v !== undefined)) as Session; // keep fields the user filled in
    byKind[s.kind] = (byKind[s.kind] || 0) + 1;
    // idempotent: same folder + name + kind is the same session; keep saved passwords
    const i = all.findIndex(x => x.name === s.name && x.folder === s.folder && x.kind === s.kind);
    if (i >= 0) {
      const o = all[i];
      // keep saved secrets only if the target is unchanged; otherwise a modified ini could redirect them
      const same = o.host === s.host && (o.port || 0) === (s.port || 0) && (o.username || '') === (s.username ?? o.username ?? '') && (o.privateKeyPath || '') === (s.privateKeyPath || '');
      all[i] = { ...o, ...s, id: o.id, password: same ? o.password : undefined, passphrase: same ? o.passphrase : undefined }; updated++;
    }
    else { all.push({ ...s, id: randomUUID() }); added++; }
  }
  writeStore(all);
  return { added, updated, byKind };
}
export function importSecureCrt(dir?: string): { file: string | null; added: number; updated: number; skipped: { name: string; reason: string }[]; byKind: Record<string, number> } {
  const d = dir || findSecureCrtDir();
  if (!d) return { file: null, added: 0, updated: 0, skipped: [], byKind: {} };
  const rep = parseSecureCrtDir(d);
  return { file: d, skipped: rep.skipped, ...mergeImported(rep.imported) };
}
ipcMain.handle('import:securecrt', async (_e, pick: boolean) => {
  let dir: string | undefined;
  if (pick) {
    const r = await dialog.showOpenDialog(win!, { title: 'Select the SecureCRT Sessions folder', properties: ['openDirectory'] });
    if (r.canceled) return null; dir = r.filePaths[0];
  }
  return importSecureCrt(dir);
});
ipcMain.handle('import:mobaxterm', async (_e, pick: boolean) => {
  let file: string | undefined;
  if (pick) {
    const r = await dialog.showOpenDialog(win!, { title: 'Select MobaXterm.ini', filters: [{ name: 'MobaXterm config', extensions: ['ini', 'mxtsessions'] }], properties: ['openFile'] });
    if (r.canceled) return null; file = r.filePaths[0];
  }
  return importMoba(file);
});
ipcMain.on('conn:break', (_e, id: string) => conns.get(id)?.sendBreak?.());

// ---------- connections ----------
interface Conn {
  write(d: string): void; resize(c: number, r: number): void; close(): void;
  sftp?: () => Promise<SFTPWrapper>;
  ssh?: Client;
  sendBreak?: (ms?: number) => Promise<void>;
}
export const conns = new Map<string, Conn>();
// Per-connection output log so an AI client can read what the terminal printed.
interface Meta { name: string; kind: string; sessionId: string; log: string; base: number; closed?: string; opened: number }
export const metas = new Map<string, Meta>();
const LOG_MAX = 512 * 1024;
const emitData = (id: string, d: Buffer | string) => {
  const s = typeof d === 'string' ? d : d.toString('utf8');
  const m = metas.get(id);
  if (m) { m.log += s; if (m.log.length > LOG_MAX) { const cut = m.log.length - LOG_MAX; m.log = m.log.slice(cut); m.base += cut; } }
  logs.get(id)?.stream.write(clean(s));
  send('conn:data', id, s);
};
const emitClosed = (id: string, why: string) => {
  const m = metas.get(id); if (m && !m.closed) m.closed = why;
  logs.get(id)?.stream.write(`\n[${new Date().toISOString()}] ${why}\n`); stopLog(id);
  if (conns.delete(id)) send('conn:closed', id, why);
};

function secrets(s: Session): Session {
  // an unsaved quick-connect arrives with plaintext; a stored one is looked up by id
  const stored = s.id ? readStore().find(x => x.id === s.id) : undefined;
  // the host/target always come from the store; a username typed at the prompt is only honoured when none is saved
  if (stored) s = { ...s, kind: stored.kind, host: stored.host, port: stored.port, username: stored.username || s.username, shell: stored.shell,
    privateKeyPath: stored.privateKeyPath, serialPath: stored.serialPath, jumpSessionId: stored.jumpSessionId, tunnels: stored.tunnels, credentialId: stored.credentialId,
    logToFile: stored.logToFile };
  const credId = s.credentialId ?? stored?.credentialId;
  const cred = credId ? readCreds().find(c => c.id === credId) : undefined;
  return { ...s,
    username: s.username || stored?.username || cred?.username,
    password: s.password || (cred ? dec(cred.password) || dec(stored?.password) : dec(stored?.password)),
    passphrase: s.passphrase || dec(stored?.passphrase) };
}

// Older Cisco IOS / network gear only speaks legacy SSH algorithms (DH group1/group14-sha1, ssh-rsa/ssh-dss,
// CBC ciphers, hmac-sha1/md5). ssh2 disables these by default; append them so modern ones are still
// negotiated first and legacy ones are used only when the device offers nothing better (same as MobaXterm).
const LEGACY_ALGORITHMS = {
  kex: { append: ['diffie-hellman-group-exchange-sha1', 'diffie-hellman-group14-sha1', 'diffie-hellman-group1-sha1'] },
  serverHostKey: { append: ['ssh-rsa', 'ssh-dss'] },
  cipher: { append: ['aes256-cbc', 'aes192-cbc', 'aes128-cbc', '3des-cbc'] },
  hmac: { append: ['hmac-sha1', 'hmac-md5', 'hmac-sha1-96', 'hmac-md5-96'] },
};
const knownFile = () => path.join(app.getPath('userData'), 'known_hosts.json');
const readKnown = (): Record<string, string> => readJson<Record<string, string>>(knownFile(), {});
const fingerprint = (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
const hostKeyQueue = new Map<string, Promise<boolean>>(); // one prompt per host at a time
async function checkHostKey(host: string, port: number, key: Buffer): Promise<boolean> {
  const id = `${host}:${port}`; const fp = fingerprint(key);
  const known = readKnown()[id];
  if (known === fp) return true;
  const pending = hostKeyQueue.get(id); if (pending) return pending;
  const ask = (async () => {
    let ok = false;
    if (!known && process.env.TERMHUB_QA_TRUST_NEW_HOSTS === '1') ok = true; // QA only: first-use keys of local test servers
    else if (!known) {
      const r = await dialog.showMessageBox(win!, { type: 'question', title: 'New SSH host', buttons: ['Trust and connect', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
        message: `First connection to ${id}`, detail: `The server's host key fingerprint is:\n${fp}\n\nIf you are unsure, check it with the device owner. TermHub will remember it and warn you if it ever changes.` });
      ok = r.response === 0;
    } else {
      const r = await dialog.showMessageBox(win!, { type: 'warning', title: 'SSH HOST KEY CHANGED', buttons: ['Cancel (recommended)', 'Accept the new key and connect'], defaultId: 0, cancelId: 0, noLink: true,
        message: `WARNING: the host key of ${id} has changed!`,
        detail: `Someone could be intercepting the connection (man-in-the-middle), or the device was replaced or re-keyed.\n\nSaved:  ${known}\nNow:    ${fp}\n\nOnly accept if you know why the key changed.` });
      ok = r.response === 1;
    }
    if (ok) { const all = readKnown(); all[id] = fp; writeJson(knownFile(), all); }
    return ok;
  })().finally(() => hostKeyQueue.delete(id));
  hostKeyQueue.set(id, ask);
  return ask;
}
const sshConfig = (s: Session) => {
  const firstUse = !readKnown()[`${s.host}:${s.port || 22}`];
  const cfg: any = { host: s.host, port: s.port || 22, username: s.username, keepaliveInterval: 15000, readyTimeout: firstUse ? 120000 : 20000, tryKeyboard: true,
    algorithms: LEGACY_ALGORITHMS,
    hostVerifier: (key: Buffer, verify: (ok: boolean) => void) => { checkHostKey(s.host!, s.port || 22, key).then(verify, () => verify(false)); } };
  if (s.password) cfg.password = s.password;
  if (s.privateKeyPath) { cfg.privateKey = fs.readFileSync(s.privateKeyPath); if (s.passphrase) cfg.passphrase = s.passphrase; }
  return cfg;
};
const answerKbd = (c: Client, s: Session) => c.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(q => (/pass(word|code|phrase)?/i.test(q.prompt) ? s.password || '' : ''))));

export { parseTunnels };

// Connect an ssh2 Client either directly or through a jump (bastion) session.
function connectVia(c: Client, s: Session, onJumpReady: (j: Client) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const cfg = sshConfig(s); answerKbd(c, s);
    c.on('ready', () => c.setNoDelay(true)); // Nagle + delayed ACK add 40-200ms per keystroke echo
    if (!s.jumpSessionId) { c.connect(cfg); return resolve(); }
    const jumpSaved = readStore().find(x => x.id === s.jumpSessionId);
    if (!jumpSaved || jumpSaved.kind !== 'ssh') return reject(new Error('Jump host session not found (it must be a saved SSH session)'));
    // stored records hold encrypted secrets: strip them so secrets() decrypts instead of reusing the blob
    const js = secrets({ ...jumpSaved, password: undefined, passphrase: undefined });
    const j = new Client(); answerKbd(j, js); j.on('ready', () => j.setNoDelay(true));
    j.on('error', e => reject(new Error(`Jump host ${js.name}: ${e.message}`)));
    j.on('ready', () => {
      j.forwardOut('127.0.0.1', 0, s.host!, s.port || 22, (err, sock) => {
        if (err) { j.end(); return reject(new Error(`Jump host ${js.name} could not reach ${s.host}:${s.port || 22}: ${err.message}`)); }
        onJumpReady(j); c.connect({ ...cfg, sock }); resolve();
      });
    });
    j.connect(sshConfig(js));
  });
}

function openSsh(id: string, s: Session): Promise<OpenResult> {
  return new Promise((resolve, reject) => {
    const c = new Client();
    let sftpP: Promise<SFTPWrapper> | undefined;
    let jump: Client | null = null;
    const servers: net.Server[] = [];
    let tunnels: ReturnType<typeof parseTunnels>;
    try { tunnels = parseTunnels(s.tunnels); } catch (e) { return reject(e); }
    const teardown = () => { for (const sv of servers) sv.close(); jump?.end(); };
    c.on('ready', async () => {
      // local port forwards through this SSH connection
      const notes: string[] = [];
      for (const t of tunnels) {
        const sv = net.createServer(sock => {
          c.forwardOut(sock.remoteAddress || '127.0.0.1', sock.remotePort || 0, t.host, t.rport, (err, ch) => {
            if (err) { sock.destroy(); return; }
            sock.pipe(ch).pipe(sock); sock.on('error', () => ch.close()); ch.on('error', () => sock.destroy());
          });
        });
        await new Promise<void>(res => { sv.once('error', e => { notes.push(`✖ 127.0.0.1:${t.lport} → ${t.host}:${t.rport} (${(e as Error).message})`); res(); }); sv.listen(t.lport, '127.0.0.1', () => { notes.push(`✔ 127.0.0.1:${t.lport} → ${t.host}:${t.rport}`); res(); }); });
        servers.push(sv);
      }
      c.shell({ term: 'xterm-256color', cols: 80, rows: 24 }, (err, st) => {
        if (err) { c.end(); teardown(); return reject(err); }
        st.on('data', (d: Buffer) => emitData(id, d));
        st.stderr?.on('data', (d: Buffer) => emitData(id, d));
        st.on('close', () => { c.end(); emitClosed(id, 'Session closed'); });
        conns.set(id, {
          write: d => st.write(d),
          resize: (cols, rows) => st.setWindow(rows, cols, 0, 0),
          close: () => c.end(),
          ssh: c,
          sftp: () => (sftpP ??= new Promise<SFTPWrapper>((res, rej) => c.sftp((e, sf) => {
            if (e) { sftpP = undefined; return rej(e); }
            sf.on('close', () => { sftpP = undefined; }); res(sf);
          }))),
        });
        const info = [jump ? `Connected via jump host` : '', notes.length ? `Tunnels:\r\n  ${notes.join('\r\n  ')}` : ''].filter(Boolean).join('\r\n');
        resolve({ connId: id, sftp: true, info: info || undefined });
      });
    });
    c.on('error', e => { const err = /verification failed/i.test(e.message) ? new Error('Host key not trusted, connection cancelled (see the SSH host key prompt).') : e; teardown(); emitClosed(id, err.message); reject(err); });
    c.on('close', () => { teardown(); emitClosed(id, 'Connection closed'); });
    connectVia(c, s, j => { jump = j; }).catch(e => { teardown(); reject(e); });
  });
}

function openLocal(id: string, s: Session, cols = 80, rows = 24): OpenResult {
  const cmdline = s.shell?.trim() || (process.platform === 'win32' ? 'powershell.exe' : process.env.SHELL || '/bin/bash');
  const [shell, ...baseArgs] = cmdline.match(/"[^"]*"|\S+/g)!.map(a => a.replace(/^"|"$/g, ''));
  const args = withGcloudShim(shell, baseArgs);
  const env = process.env;
  let pty: any;
  try { pty = require('@homebridge/node-pty-prebuilt-multiarch'); } catch { /* fall back below */ }
  if (pty) {
    const p = pty.spawn(shell, args, { name: 'xterm-256color', cols, rows, cwd: os.homedir(), env });
    p.onData((d: string) => emitData(id, d));
    p.onExit(() => emitClosed(id, 'Shell exited'));
    conns.set(id, { write: d => p.write(d), resize: (c, r) => { try { p.resize(c, r); } catch { /* exited */ } }, close: () => p.kill() });
    return { connId: id, sftp: false };
  }
  const cp: ChildProcess = spawn(shell, args, { cwd: os.homedir(), env });
  cp.stdout?.on('data', d => emitData(id, d)); cp.stderr?.on('data', d => emitData(id, d));
  cp.on('exit', () => emitClosed(id, 'Shell exited'));
  conns.set(id, { write: d => cp.stdin?.write(d.replace(/\r/g, '\n')), resize: () => {}, close: () => cp.kill() });
  return { connId: id, sftp: false, info: 'No PTY module available; running with plain pipes.' };
}

function openTelnet(id: string, s: Session): Promise<OpenResult> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(s.port || 23, s.host!); sock.setNoDelay(true);
    const IAC = 255, DONT = 254, DO = 253, WONT = 252, WILL = 251, SB = 250, SE = 240;
    let carry: number[] = [];
    sock.once('connect', () => {
      conns.set(id, { write: d => sock.write(d), resize: () => {}, close: () => sock.destroy() });
      resolve({ connId: id, sftp: false });
    });
    sock.on('data', (buf: Buffer) => {
      const out: number[] = []; const bytes = [...carry, ...buf]; carry = [];
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b !== IAC) { out.push(b); continue; }
        const cmd = bytes[i + 1];
        if (cmd === undefined) { carry = [b]; break; }
        if (cmd === IAC) { out.push(IAC); i++; continue; }
        if (cmd === SB) { const e = bytes.indexOf(SE, i + 2); if (e < 0) { carry = bytes.slice(i); break; } i = e; continue; }
        const opt = bytes[i + 2];
        if (opt === undefined) { carry = bytes.slice(i); break; }
        if (cmd === DO) sock.write(Buffer.from([IAC, WONT, opt]));
        else if (cmd === WILL) sock.write(Buffer.from([IAC, DONT, opt]));
        i += 2;
      }
      if (out.length) emitData(id, Buffer.from(out));
    });
    sock.on('error', e => { emitClosed(id, e.message); reject(e); });
    sock.on('close', () => emitClosed(id, 'Connection closed'));
  });
}

function openSerial(id: string, s: Session): Promise<OpenResult> {
  return new Promise((resolve, reject) => {
    const { SerialPort } = require('serialport');
    if (!s.serialPath) return reject(new Error('No serial port selected'));
    // Cisco console default: 9600 8N1, no flow control
    const p = new SerialPort({ path: s.serialPath, baudRate: s.baudRate || 9600, dataBits: s.dataBits || 8, stopBits: s.stopBits || 1,
      parity: s.parity || 'none', rtscts: s.flowControl === 'rtscts', xon: s.flowControl === 'xonxoff', xoff: s.flowControl === 'xonxoff' }, (err: Error | null) => {
      if (err) return reject(new Error(`${s.serialPath}: ${err.message}${/access denied|busy/i.test(err.message) ? ' (port in use by another program, e.g. MobaXterm/PuTTY?)' : ''}`));
      p.on('data', (d: Buffer) => emitData(id, d));
      p.on('close', () => emitClosed(id, 'Port closed'));
      p.on('error', (e: Error) => emitClosed(id, e.message));
      conns.set(id, { write: d => p.write(d), resize: () => {}, close: () => p.isOpen && p.close(),
        // BREAK for ROMMON / password recovery (Cisco expects ~0.3–1s)
        sendBreak: (ms = 600) => new Promise<void>(res => p.set({ brk: true }, () => setTimeout(() => p.set({ brk: false }, () => res()), ms))) });
      resolve({ connId: id, sftp: false, info: `Serial ${s.serialPath} ${s.baudRate || 9600} ${s.dataBits || 8}${(s.parity || 'none')[0].toUpperCase()}${s.stopBits || 1}` });
    });
  });
}

function openRdp(id: string, s: Session): OpenResult {
  const file = path.join(os.tmpdir(), `termhub-${id}.rdp`);
  const clean1 = (v?: string | number) => String(v ?? '').replace(/[\r\n]/g, '');
  if (!/^[\w.:\-\[\]]+$/.test(clean1(s.host))) throw new Error('Invalid RDP host');
  fs.writeFileSync(file, `full address:s:${clean1(s.host)}${s.port ? ':' + Number(s.port) : ''}\r\nusername:s:${clean1(s.username)}\r\nprompt for credentials:i:1\r\n`);
  if (process.platform !== 'win32') throw new Error('RDP launch uses mstsc.exe and is Windows-only');
  const cp = spawn('mstsc.exe', [file], { detached: true, stdio: 'ignore' });
  cp.unref();
  setTimeout(() => fs.rm(file, () => {}), 15000);
  return { connId: id, sftp: false, info: `Launched Windows Remote Desktop (mstsc) for ${s.host}.` };
}

// VNC: bridge a local WebSocket to the VNC server's TCP port so noVNC can speak RFB in the renderer.
function openVnc(id: string, s: Session): Promise<OpenResult> {
  return new Promise((resolve, reject) => {
    const probe = net.connect(s.port || 5900, s.host!);
    probe.once('error', reject);
    probe.once('connect', () => {
      probe.destroy();
      const token = randomBytes(18).toString('hex'); let used = false;
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 16 * 1024 * 1024,
        verifyClient: (info: { origin: string; req: { url?: string } }) => !used && info.req.url === '/' + token && (info.origin === 'file://' || info.origin === 'null' || !info.origin) });
      wss.on('connection', ws => {
        used = true;
        const t = net.connect(s.port || 5900, s.host!);
        t.on('data', d => ws.send(d)); t.on('close', () => ws.close()); t.on('error', () => ws.close());
        ws.on('message', m => t.write(m as Buffer)); ws.on('close', () => t.destroy());
      });
      wss.on('listening', () => {
        const port = (wss.address() as net.AddressInfo).port;
        conns.set(id, { write: () => {}, resize: () => {}, close: () => { for (const c of wss.clients) c.terminate(); wss.close(); } });
        resolve({ connId: id, sftp: false, wsUrl: `ws://127.0.0.1:${port}/${token}`, vncPassword: s.password });
      });
    });
  });
}

export async function openConn(raw: Session): Promise<OpenResult> {
  const s = secrets(raw); const id = randomUUID();
  metas.set(id, { name: s.name || s.kind, kind: s.kind, sessionId: s.id, log: '', base: 0, opened: Date.now() });
  try {
    let r: OpenResult;
    switch (s.kind) {
      case 'ssh': r = await openSsh(id, s); break;
      case 'local': r = openLocal(id, s); break;
      case 'telnet': r = await openTelnet(id, s); break;
      case 'serial': r = await openSerial(id, s); break;
      case 'rdp': return openRdp(id, s);
      case 'vnc': return await openVnc(id, s);
      default: throw new Error('Unknown session type');
    }
    if (s.logToFile || readSettings().autoLog) {
      try { r.logFile = startLog(id) ?? undefined; }
      catch (e: any) { r.info = [r.info, `Logging is off: could not write to the log folder (${e.message})`].filter(Boolean).join('\r\n'); }
    }
    return r;
  } catch (e) { metas.delete(id); throw e; }
}
ipcMain.handle('conn:open', (_e, raw: Session) => openConn(raw));
export const sessionsPublic = () => readStore().map(s => ({ id: s.id, name: s.name, folder: s.folder, kind: s.kind, host: s.host, port: s.port, username: s.username,
  serialPath: s.serialPath, baudRate: s.baudRate, dataBits: s.dataBits, stopBits: s.stopBits, parity: s.parity, flowControl: s.flowControl, shell: s.shell, privateKeyPath: s.privateKeyPath, hasPassword: !!s.password }));
export const notifyUi = (ch: string, ...a: unknown[]) => send(ch, ...a);
ipcMain.on('conn:write', (_e, id: string, d: string) => conns.get(id)?.write(d));
ipcMain.on('conn:resize', (_e, id: string, c: number, r: number) => conns.get(id)?.resize(c, r));
ipcMain.on('conn:close', (_e, id: string) => { const c = conns.get(id); conns.delete(id); metas.delete(id); c?.close(); });

// ---------- SFTP ----------
export const sftpOf = async (id: string) => { const c = conns.get(id); if (!c?.sftp) throw new Error('No SFTP on this tab'); return c.sftp(); };
const p = <T>(fn: (cb: (e: Error | null | undefined, r?: T) => void) => void) => new Promise<T>((res, rej) => fn((e, r) => (e ? rej(e) : res(r as T))));

ipcMain.handle('sftp:list', async (_e, id: string, dir: string): Promise<{ cwd: string; entries: FileEntry[] }> => {
  const sf = await sftpOf(id);
  const cwd = await p<string>(cb => sf.realpath(dir || '.', cb));
  const list = await p<any[]>(cb => sf.readdir(cwd, cb));
  const isDir = async (l: any) => l.longname.startsWith('d') || (l.longname.startsWith('l') && await p<any>(cb => sf.stat(path.posix.join(cwd, l.filename), cb)).then(a => a.isDirectory(), () => false));
  const entries = (await Promise.all(list.map(async l => ({ name: l.filename, dir: await isDir(l), size: l.attrs.size, mtime: l.attrs.mtime * 1000 }))))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  return { cwd, entries };
});
ipcMain.handle('sftp:download', async (_e, id: string, remote: string) => {
  const sf = await sftpOf(id);
  const r = await dialog.showSaveDialog(win!, { defaultPath: path.basename(remote) });
  if (r.canceled || !r.filePath) return null;
  await p<void>(cb => sf.fastGet(remote, r.filePath!, cb as any));
  return r.filePath;
});
ipcMain.handle('sftp:upload', async (_e, id: string, dir: string) => {
  const sf = await sftpOf(id);
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  for (const f of r.filePaths) await p<void>(cb => sf.fastPut(f, path.posix.join(dir, path.basename(f)), cb as any));
  return r.filePaths.map(f => path.basename(f));
});
ipcMain.handle('sftp:mkdir', async (_e, id: string, d: string) => { const sf = await sftpOf(id); await p<void>(cb => sf.mkdir(d, cb as any)); });
ipcMain.handle('sftp:delete', async (_e, id: string, f: string, isDir: boolean) => {
  const sf = await sftpOf(id);
  await p<void>(cb => (isDir ? sf.rmdir(f, cb as any) : sf.unlink(f, cb as any)));
});

// ---------- window ----------
app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1280, height: 800, backgroundColor: '#1e1f22', title: 'TermHub',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  // links (e.g. OSC 8 hyperlinks printed by a server) open in the system browser; never as an app window
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.setMenuBarVisibility(false);
  // macOS needs an app menu for Cmd+C/V/A/Q/H/M to work; Windows keeps the menu bar hidden.
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
    ]));
  }
  win.loadFile(path.join(__dirname, 'index.html'));
  const methods = createMethods({ conns, metas, openConn, sessionsPublic, notifyUi, sftpOf, serialList, importMoba });
  if (process.env.TERMHUB_NO_AI !== '1') startControlServer(app.getPath('userData'), methods).catch(e => console.error('control server:', e));
  initAssistant(app.getPath('userData'), methods, () => win, () => activeConn);
});
app.on('before-quit', () => { for (const c of conns.values()) { try { c.close(); } catch { /* already closed */ } } });
app.on('window-all-closed', () => { for (const c of conns.values()) c.close(); app.quit(); });

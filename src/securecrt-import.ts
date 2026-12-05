// Import saved sessions from a SecureCRT "Sessions" folder (one .ini file per session, subfolders = folders).
// Passwords are NOT imported: SecureCRT keeps them encrypted and TermHub asks once on first connect.
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Session } from './shared';

const MAX_FILES = 5000, MAX_DEPTH = 8, MAX_BYTES = 1_000_000;
const SKIP_FILES = new Set(['__folderdata__.ini', 'default.ini', 'global.ini']);
const HOST = /^[A-Za-z0-9._:%-]{1,253}$/;
const USER = /^[^\s"'`$&|;<>\\]{1,64}$/;
const PARITY: Session['parity'][] = ['none', 'odd', 'even', 'mark', 'space'];

export function findSecureCrtDir(): string | null {
  const cands = [process.env.TERMHUB_SECURECRT_DIR, process.env.APPDATA && path.join(process.env.APPDATA, 'VanDyke', 'Config', 'Sessions')];
  for (const c of cands) { try { if (c && fs.statSync(c).isDirectory()) return c; } catch { /* not there */ } }
  return null;
}

// Lines look like:  S:"Hostname"=host   D:"[SSH2] Port"=00000016 (hex)   Z:"..."=...
function parseIni(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const g = line.match(/^[SDZBMAXTE]:"(.+?)"=(.*)$/);
    if (g) m.set(g[1].toLowerCase(), g[2]);
  }
  return m;
}
const hex = (v: string | undefined) => (v && /^[0-9a-f]{1,8}$/i.test(v) ? parseInt(v, 16) : undefined);

export function parseSecureCrtSession(text: string, name: string, folder: string): { session?: Session; skip?: string } {
  const f = parseIni(text);
  const proto = (f.get('protocol name') || '').trim();
  const base = { id: '', name, folder, importedFrom: 'securecrt' };
  const host = (f.get('hostname') || '').trim();
  const user = (f.get('username') || '').trim();
  const needHost = () => (HOST.test(host) ? null : 'missing or invalid host');
  const username = USER.test(user) ? user : undefined;
  switch (proto.toLowerCase()) {
    case 'ssh2': case 'ssh1': {
      const err = needHost(); if (err) return { skip: err };
      const key = (f.get('identity filename v2') || f.get('identity filename') || '').replace(/^\*/, '').trim();
      return { session: { ...base, kind: 'ssh', host, port: hex(f.get(proto.toLowerCase() === 'ssh1' ? '[ssh1] port' : '[ssh2] port')) || 22, username, privateKeyPath: key || undefined } };
    }
    case 'telnet': {
      const err = needHost(); if (err) return { skip: err };
      return { session: { ...base, kind: 'telnet', host, port: hex(f.get('port')) || 23 } };
    }
    case 'serial': {
      const com = (f.get('com port') || '').trim();
      if (!/^(COM\d{1,3}|\/dev\/[\w./-]+)$/i.test(com)) return { skip: 'missing or invalid serial port' };
      const data = hex(f.get('data bits')); const stop = hex(f.get('stop bits'));
      const rtscts = hex(f.get('rts/cts flow control')) === 1, xon = hex(f.get('xon/xoff flow control')) === 1;
      return { session: { ...base, kind: 'serial', serialPath: com, baudRate: hex(f.get('baud rate')) || 9600,
        dataBits: data === 5 || data === 6 || data === 7 ? data : 8, stopBits: stop === 2 ? 2 : 1,
        parity: PARITY[hex(f.get('parity')) ?? 0] ?? 'none', flowControl: rtscts ? 'rtscts' : xon ? 'xonxoff' : 'none' } };
    }
    case 'rdp': {
      const err = needHost(); if (err) return { skip: err };
      return { session: { ...base, kind: 'rdp', host, port: hex(f.get('port')) || 3389, username } };
    }
    default: return { skip: `unsupported SecureCRT protocol "${proto || 'unknown'}"` };
  }
}

export interface SecureCrtReport { dir: string; imported: Session[]; skipped: { name: string; reason: string }[] }

export function parseSecureCrtDir(dir: string): SecureCrtReport {
  const imported: Session[] = []; const skipped: SecureCrtReport['skipped'] = [];
  let files = 0;
  const walk = (cur: string, rel: string[], depth: number) => {
    if (depth > MAX_DEPTH) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.isSymbolicLink()) continue; // never follow links out of the folder
      const full = path.join(cur, e.name);
      if (e.isDirectory()) { walk(full, [...rel, e.name], depth + 1); continue; }
      if (!e.isFile() || !/\.ini$/i.test(e.name) || SKIP_FILES.has(e.name.toLowerCase())) continue;
      if (++files > MAX_FILES) return;
      const name = e.name.replace(/\.ini$/i, '');
      try {
        if (fs.statSync(full).size > MAX_BYTES) { skipped.push({ name, reason: 'file too large' }); continue; }
        const r = parseSecureCrtSession(fs.readFileSync(full, 'utf8').replace(/^﻿/, ''), name, rel.join(' / ') || 'SecureCRT');
        if (r.session) imported.push(r.session); else skipped.push({ name, reason: r.skip! });
      } catch { skipped.push({ name, reason: 'could not be read' }); }
    }
  };
  walk(dir, [], 0);
  return { dir, imported, skipped };
}

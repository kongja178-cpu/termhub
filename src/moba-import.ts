// Import saved sessions (bookmarks) from a MobaXterm.ini file.
// Passwords are NOT imported: MobaXterm keeps them encrypted, and TermHub asks once on first connect.
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { execFileSync } from 'node:child_process';
import type { Session } from './shared';

export function findMobaIni(): string[] {
  if (process.env.TERMHUB_MOBA_INI) return [process.env.TERMHUB_MOBA_INI]; // tests: never touch the real config
  const c: string[] = [];
  try { // installed edition records the active ini path in the registry
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Mobatek\\MobaXterm', '/v', 'LastIniPath'], { encoding: 'utf8', windowsHide: true });
    const m = out.match(/LastIniPath\s+REG_\w+\s+(.+)/); if (m) c.push(m[1].trim());
  } catch { /* not installed / not windows */ }
  const docs = [path.join(os.homedir(), 'Documents'), ...fs.readdirSync(os.homedir()).filter(d => d.startsWith('OneDrive')).map(d => path.join(os.homedir(), d, 'Documents'))];
  for (const d of docs) c.push(path.join(d, 'MobaXterm', 'MobaXterm.ini'));
  if (process.env.APPDATA) c.push(path.join(process.env.APPDATA, 'MobaXterm', 'MobaXterm.ini'));
  const seen = new Set<string>();
  return c.filter(p => { try { const r = fs.realpathSync(p); if (seen.has(r)) return false; seen.add(r); return fs.statSync(r).isFile(); } catch { return false; } });
}

const PARITY: Session['parity'][] = ['none', 'odd', 'even', 'mark', 'space'];
const FLOW: Session['flowControl'][] = ['none', 'xonxoff', 'rtscts'];

export type ImportedSession = Session & { credRef?: string };
export interface ImportReport { file: string; imported: ImportedSession[]; skipped: { name: string; reason: string }[]; credentialUsers: Record<string, string | undefined> }

// MobaXterm "stored credentials": a session username written as "[Name]" refers to credential "Name".
// Each credential is "username:<encrypted password>" in the ini [Credentials] section or the registry
// (HKCU\Software\Mobatek\MobaXterm\C). Only the plain-text username part is read; passwords are never touched.
function credentialUsers(iniText: string, names: string[]): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  let section = '';
  for (const line of iniText.split(/\r?\n/)) {
    const sec = line.match(/^\[(.+)\]\s*$/); if (sec) { section = sec[1]; continue; }
    if (section !== 'Credentials') continue;
    const eq = line.indexOf('='); if (eq < 0) continue;
    const v = line.slice(eq + 1); const c = v.indexOf(':');
    out[line.slice(0, eq)] = c > 0 ? v.slice(0, c) : undefined;
  }
  const missing = names.filter(n => !(n in out));
  if (missing.length && process.platform === 'win32' && !process.env.TERMHUB_MOBA_INI) {
    try {
      const reg = execFileSync('reg', ['query', 'HKCU\\Software\\Mobatek\\MobaXterm\\C'], { encoding: 'utf8', windowsHide: true });
      for (const l of reg.split(/\r?\n/)) {
        const m = l.match(/^\s{4}(.+?)\s{4}REG_SZ\s{4}(.*)$/); if (!m || !missing.includes(m[1])) continue;
        const c = m[2].indexOf(':'); out[m[1]] = c > 0 ? m[2].slice(0, c) : undefined;
      }
    } catch { /* no registry credentials */ }
  }
  for (const n of names) if (!(n in out)) out[n] = undefined;
  return out;
}
const userField = (u: string | undefined) => {
  const m = (u || '').match(/^\[(.+)\]$/);
  return m ? { username: undefined, credRef: m[1] } : { username: u || undefined };
};

export function parseMobaIni(file: string): ImportReport {
  const raw = fs.readFileSync(file);
  const text = raw[0] === 0xef && raw[1] === 0xbb ? raw.toString('utf8').slice(1) : raw.toString('latin1');
  const imported: ImportedSession[] = []; const skipped: ImportReport['skipped'] = [];
  const profile = os.homedir();
  let section = ''; let folder = '';
  for (const line of text.split(/\r?\n/)) {
    const sec = line.match(/^\[(.+)\]\s*$/);
    if (sec) { section = sec[1]; folder = ''; continue; }
    if (!/^Bookmarks(_\d+)?$/.test(section)) continue;
    const eq = line.indexOf('='); if (eq < 0) continue;
    const key = line.slice(0, eq); const val = line.slice(eq + 1);
    if (key === 'SubRep') { folder = val.split('\\').filter(Boolean).join(' / '); continue; }
    if (key === 'ImgNum' || !val.startsWith('#')) continue;
    const groups = val.split('#'); // "", icon, "type%f1%f2...", terminal settings, ...
    const f = (groups[2] ?? '').split('%');
    const type = f[0]; const name = key.trim();
    const base = { id: '', name, folder: folder || 'MobaXterm', importedFrom: 'mobaxterm' };
    const num = (s: string | undefined, d?: number) => (s && /^\d+$/.test(s) ? Number(s) : d);
    switch (type) {
      case '0': { // SSH: host, port, user, ..., private key at field 14
        const key = (f[14] || '').replace(/_ProfileDir_/gi, profile).replace(/_CurrentDrive_/gi, process.env.SystemDrive || 'C:');
        imported.push({ ...base, kind: 'ssh', host: f[1], port: num(f[2], 22), ...userField(f[3]), privateKeyPath: key || undefined });
        break;
      }
      case '1': imported.push({ ...base, kind: 'telnet', host: f[1], port: num(f[2], 23) }); break;
      case '4': imported.push({ ...base, kind: 'rdp', host: f[1], port: num(f[2], 3389), ...userField(f[3]) }); break;
      case '5': imported.push({ ...base, kind: 'vnc', host: f[1], port: num(f[2], 5900) }); break;
      case '8': { // Serial: ?, speed (custom speeds are prefixed with "100"), databits idx, stopbits idx, parity idx, flow idx, ?, port label
        let baud = num(f[2], 9600)!; if (baud >= 1_000_000 && String(baud).startsWith('100')) baud = Number(String(baud).slice(3));
        const com = (f[8] || '').match(/\b(COM\d+)\b/i)?.[1] ?? (f[8] || '').trim().split(/\s+/)[0];
        imported.push({ ...base, kind: 'serial', serialPath: com, baudRate: baud,
          dataBits: ([5, 6, 7, 8] as const)[num(f[3], 3)!] ?? 8, stopBits: num(f[4], 0) === 2 ? 2 : 1,
          parity: PARITY[num(f[5], 0)!] ?? 'none', flowControl: FLOW[num(f[6], 0)!] ?? 'none' });
        break;
      }
      case '14': // WSL distro name only — never let an ini smuggle extra arguments into the command line
        if (f[1] && f[1] !== 'Default' && !/^[\w.-]+$/.test(f[1])) { skipped.push({ name, reason: 'invalid WSL distribution name' }); break; }
        imported.push({ ...base, kind: 'local', shell: f[1] && f[1] !== 'Default' ? `wsl.exe -d ${f[1]}` : 'wsl.exe' }); break;
      case '10': imported.push({ ...base, kind: 'local' }); break;
      default: skipped.push({ name, reason: `unsupported MobaXterm session type ${type}` });
    }
  }
  const refs = [...new Set(imported.map(s => s.credRef).filter((x): x is string => !!x))];
  return { file, imported, skipped, credentialUsers: credentialUsers(text, refs) };
}

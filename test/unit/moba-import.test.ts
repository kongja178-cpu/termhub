import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseMobaIni } from '../../src/moba-import';

const INI = [
  '[Bookmarks]',
  'SubRep=',
  'ImgNum=42',
  'router1=#109#0%10.0.0.1%2222%admin#MobaFont',
  'labbox=#109#0%10.0.0.9%%[Lab]#MobaFont',
  'ftp=#130#2%files.example.com#MobaFont',
  '',
  '[Bookmarks_1]',
  'SubRep=Site\\Core',
  'ImgNum=41',
  'sw-telnet=#98#1%10.0.0.2%#MobaFont',
  'console=#131#8%-1%9600%3%0%0%0%%COM6  (Prolific USB-to-Serial)#MobaFont',
  'console-fast=#131#8%-1%1001500000%3%0%1%2%%COM7#MobaFont',
  'ubuntu=#140#14%Ubuntu#MobaFont',
  'evil=#140#14%Ubuntu --exec calc.exe#MobaFont',
  '',
  '[Credentials]',
  'Lab=labuser:ENCRYPTEDBLOB',
].join('\r\n');

let dir = ''; let file = ''; let prevEnv: string | undefined;
before(() => {
  prevEnv = process.env.TERMHUB_MOBA_INI;
  process.env.TERMHUB_MOBA_INI = 'test'; // never fall back to the real registry
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-moba-'));
  file = path.join(dir, 'MobaXterm.ini');
  fs.writeFileSync(file, INI, 'latin1');
});
after(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  if (prevEnv === undefined) delete process.env.TERMHUB_MOBA_INI; else process.env.TERMHUB_MOBA_INI = prevEnv;
});

const byName = (name: string) => parseMobaIni(file).imported.find(s => s.name === name);

test('imports SSH sessions with host, port and user', () => {
  assert.deepEqual(
    { ...byName('router1'), id: undefined },
    { id: undefined, name: 'router1', folder: 'MobaXterm', importedFrom: 'mobaxterm', kind: 'ssh', host: '10.0.0.1', port: 2222, username: 'admin', privateKeyPath: undefined },
  );
});

test('a [Name] username becomes a credential reference, resolved from [Credentials]', () => {
  const r = parseMobaIni(file);
  const s = r.imported.find(x => x.name === 'labbox')!;
  assert.equal(s.username, undefined);
  assert.equal(s.credRef, 'Lab');
  assert.equal(s.port, 22);
  assert.deepEqual(r.credentialUsers, { Lab: 'labuser' });
  assert.ok(!JSON.stringify(r).includes('ENCRYPTEDBLOB'), 'passwords must never be read');
});

test('folders come from SubRep, telnet gets its default port', () => {
  assert.deepEqual({ folder: byName('sw-telnet')?.folder, kind: byName('sw-telnet')?.kind, port: byName('sw-telnet')?.port },
    { folder: 'Site / Core', kind: 'telnet', port: 23 });
});

test('serial sessions map port label, baud and line settings', () => {
  const s = byName('console')!;
  assert.equal(s.kind, 'serial');
  assert.equal(s.serialPath, 'COM6');
  assert.equal(s.baudRate, 9600);
  assert.equal(s.dataBits, 8);
  assert.equal(s.stopBits, 1);
  assert.equal(s.parity, 'none');
  assert.equal(s.flowControl, 'none');
  const fast = byName('console-fast')!;
  assert.equal(fast.baudRate, 1500000, 'custom speeds are stored with a "100" prefix');
  assert.equal(fast.parity, 'odd');
  assert.equal(fast.flowControl, 'rtscts');
});

test('WSL sessions only accept a plain distribution name', () => {
  assert.equal(byName('ubuntu')?.shell, 'wsl.exe -d Ubuntu');
  const r = parseMobaIni(file);
  assert.equal(r.imported.find(s => s.name === 'evil'), undefined);
  assert.deepEqual(r.skipped.find(s => s.name === 'evil'), { name: 'evil', reason: 'invalid WSL distribution name' });
});

test('unsupported session types are reported as skipped', () => {
  assert.deepEqual(parseMobaIni(file).skipped.find(s => s.name === 'ftp'), { name: 'ftp', reason: 'unsupported MobaXterm session type 2' });
});

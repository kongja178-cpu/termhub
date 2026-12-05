import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSecureCrtSession, parseSecureCrtDir } from '../../src/securecrt-import';

// All hosts, users and paths below are synthetic (RFC 5737 documentation addresses).
const ssh = `S:"Protocol Name"=SSH2\nS:"Hostname"=192.0.2.10\nD:"[SSH2] Port"=000008ae\nS:"Username"=admin\nS:"Identity Filename V2"=*C:\\keys\\demo_key\nS:"Password V2"=02:abcdef`;

test('SSH2 session: host, hex port, user, key; password never read', () => {
  const { session } = parseSecureCrtSession(ssh, 'core-sw', 'Lab');
  assert.deepEqual(session, { id: '', name: 'core-sw', folder: 'Lab', importedFrom: 'securecrt', kind: 'ssh', host: '192.0.2.10', port: 2222, username: 'admin', privateKeyPath: 'C:\\keys\\demo_key' });
  assert.ok(!JSON.stringify(session).includes('abcdef'));
});

test('SSH2 defaults to port 22; telnet and rdp use their defaults', () => {
  assert.equal(parseSecureCrtSession('S:"Protocol Name"=SSH2\nS:"Hostname"=example.test', 'a', 'x').session?.port, 22);
  const t = parseSecureCrtSession('S:"Protocol Name"=Telnet\nS:"Hostname"=198.51.100.7', 'a', 'x').session!;
  assert.deepEqual([t.kind, t.port], ['telnet', 23]);
  const r = parseSecureCrtSession('S:"Protocol Name"=RDP\nS:"Hostname"=203.0.113.5\nS:"Username"=bob', 'a', 'x').session!;
  assert.deepEqual([r.kind, r.port, r.username], ['rdp', 3389, 'bob']);
});

test('serial session maps port, baud, bits, parity, stop bits and flow control', () => {
  const s = parseSecureCrtSession('S:"Protocol Name"=Serial\nS:"Com Port"=COM3\nD:"Baud Rate"=0001c200\nD:"Data Bits"=00000007\nD:"Parity"=00000002\nD:"Stop Bits"=00000002\nD:"RTS/CTS Flow Control"=00000001', 'con', 'x').session!;
  assert.deepEqual([s.serialPath, s.baudRate, s.dataBits, s.parity, s.stopBits, s.flowControl], ['COM3', 115200, 7, 'even', 2, 'rtscts']);
});

test('unsupported protocol, bad host and bad serial port are skipped with a reason', () => {
  assert.match(parseSecureCrtSession('S:"Protocol Name"=RLogin\nS:"Hostname"=h', 'a', 'x').skip!, /unsupported SecureCRT protocol "RLogin"/);
  assert.match(parseSecureCrtSession('S:"Protocol Name"=SSH2\nS:"Hostname"=bad host;calc', 'a', 'x').skip!, /invalid host/);
  assert.match(parseSecureCrtSession('S:"Protocol Name"=Serial\nS:"Com Port"=COM1;calc', 'a', 'x').skip!, /serial port/);
});

test('a hostile username is dropped instead of imported', () => {
  const s = parseSecureCrtSession('S:"Protocol Name"=SSH2\nS:"Hostname"=example.test\nS:"Username"=a;rm -rf', 'a', 'x').session!;
  assert.equal(s.username, undefined);
});

test('folder walk keeps the folder tree, skips metadata files, links and oversize files', () => {
  const d = mkdtempSync(join(tmpdir(), 'crt-'));
  try {
    mkdirSync(join(d, 'DC', 'Core'), { recursive: true });
    writeFileSync(join(d, 'top.ini'), ssh);
    writeFileSync(join(d, 'DC', 'Core', 'sw1.ini'), ssh);
    writeFileSync(join(d, 'DC', '__FolderData__.ini'), 'S:"Protocol Name"=SSH2\nS:"Hostname"=192.0.2.99');
    writeFileSync(join(d, 'Default.ini'), 'S:"Protocol Name"=SSH2\nS:"Hostname"=192.0.2.98');
    writeFileSync(join(d, 'weird.ini'), 'S:"Protocol Name"=Raw\nS:"Hostname"=h');
    writeFileSync(join(d, 'big.ini'), 'x'.repeat(1_100_000));
    try { symlinkSync(join(d, 'DC'), join(d, 'link'), 'junction'); } catch { /* not permitted: fine */ }
    const r = parseSecureCrtDir(d);
    assert.deepEqual(r.imported.map(s => `${s.folder}/${s.name}`).sort(), ['DC / Core/sw1', 'SecureCRT/top']);
    assert.deepEqual(r.skipped.map(s => s.name).sort(), ['big', 'weird']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

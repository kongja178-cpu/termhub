import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReadOnly, redact } from '../../src/assistant';

test('isReadOnly allows plain show/display/ping/terminal commands', () => {
  for (const cmd of [
    'show ip interface brief',
    'sh run | i hostname',
    'show running-config | section interface',
    'display interface brief',
    'ping 10.0.0.1',
    'ping 10.0.0.1 repeat 5',
    'traceroute 8.8.8.8',
    'terminal length 0',
    'uptime',
    'df -h',
  ]) assert.equal(isReadOnly(cmd), true, cmd);
});

test('isReadOnly requires approval for anything that changes state or chains commands', () => {
  for (const cmd of [
    'conf t',
    'configure terminal',
    'reload',
    'write memory',
    'copy running-config startup-config',
    'show run\nreload',
    'show run ; reload',
    'show run | redirect flash:x',
    'show $(reboot)',
    'show `reboot`',
    'uname -a; reboot',
    'rm -rf /',
    'df -h > /tmp/x',
  ]) assert.equal(isReadOnly(cmd), false, cmd);
});

test('redact hides passwords, secrets, SNMP communities and private keys', () => {
  assert.equal(redact('enable secret 5 $1$abcd$xyz'), 'enable secret 5 <redacted>');
  assert.equal(redact('username admin password 7 0822455D0A16'), 'username admin password 7 <redacted>');
  assert.equal(redact('snmp-server community public RO'), 'snmp-server community <redacted> RO');
  assert.equal(redact(' key-string 7 060506324F41'), ' key-string 7 <redacted>');
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow\nabc\n-----END RSA PRIVATE KEY-----';
  const out = redact(pem);
  assert.ok(!out.includes('MIIEow'), out);
  assert.match(out, /BEGIN RSA PRIVATE KEY-----.*<redacted>.*-----END RSA PRIVATE KEY/s);
});

test('redact leaves ordinary output alone', () => {
  const text = 'interface GigabitEthernet0/1\n description UPLINK\n ip address 10.0.0.1 255.255.255.0';
  assert.equal(redact(text), text);
});

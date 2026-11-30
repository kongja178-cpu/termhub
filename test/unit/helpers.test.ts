import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTunnels } from '../../src/tunnels';
import { checkAiBaseUrl } from '../../src/shared';
import { clean } from '../../src/control';

test('parseTunnels reads a comma separated list', () => {
  assert.deepEqual(parseTunnels('8080:10.0.0.5:80, 3390:srv:3389'), [
    { lport: 8080, host: '10.0.0.5', rport: 80 },
    { lport: 3390, host: 'srv', rport: 3389 },
  ]);
});

test('parseTunnels accepts an L: prefix and a bind address', () => {
  assert.deepEqual(parseTunnels('L:127.0.0.1:8080:web:80'), [{ lport: 8080, host: 'web', rport: 80 }]);
});

test('parseTunnels returns nothing for an empty field', () => {
  assert.deepEqual(parseTunnels(''), []);
  assert.deepEqual(parseTunnels(undefined), []);
});

test('parseTunnels rejects malformed entries', () => {
  for (const bad of ['abc', '8080:host', 'x:host:80', '8080:host:y']) assert.throws(() => parseTunnels(bad), /Bad tunnel/, bad);
});

test('checkAiBaseUrl accepts https and strips trailing slashes', () => {
  assert.equal(checkAiBaseUrl('https://api.openai.com/v1/'), 'https://api.openai.com/v1');
});

test('checkAiBaseUrl allows plain http only for local and private addresses', () => {
  for (const ok of ['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:1234/v1',
    'http://10.1.2.3/v1', 'http://192.168.1.5:11434/v1', 'http://172.16.0.1/v1', 'http://172.31.255.1/v1'])
    assert.doesNotThrow(() => checkAiBaseUrl(ok), ok);
  for (const bad of ['http://example.com/v1', 'http://172.32.0.1/v1', 'http://8.8.8.8/v1', 'ftp://localhost/'])
    assert.throws(() => checkAiBaseUrl(bad), /https/, bad);
});

test('checkAiBaseUrl rejects credentials in the URL and garbage', () => {
  assert.throws(() => checkAiBaseUrl('https://user:pw@api.example.com/v1'), /credentials/);
  assert.throws(() => checkAiBaseUrl('not a url'), /valid URL/);
});

test('clean strips ANSI codes and normalises line endings', () => {
  assert.equal(clean('\x1b[32mUP\x1b[0m\r\nline2\r'), 'UP\nline2');
  assert.equal(clean('\x1b]0;title\x07prompt#'), 'prompt#');
});

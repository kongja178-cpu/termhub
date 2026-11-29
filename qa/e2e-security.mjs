// Security regression tests. Needs qa/test-servers.mjs (SSH 2222, VNC 15900).
// Native dialogs are stubbed in the main process (app.evaluate) so host-key prompts can be answered.
import { _electron as electron } from 'playwright-core';
import { WebSocket } from 'ws';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-sec-'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 180000).unref();

// ---- unit: AI approval allowlist + secret redaction ----
const bundle = path.join(ROOT, 'dist', 'qa-assistant.cjs'); // inside the project so its externals resolve; dist/ is gitignored
await build({ entryPoints: [path.join(ROOT, 'src', 'assistant.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: bundle, external: ['electron', '@anthropic-ai/sdk', 'zod'], logLevel: 'silent' });
const { isReadOnly, redact } = createRequire(import.meta.url)(bundle);
const allowed = ['show ip interface brief', 'sh run | include hostname', 'show version | i uptime', 'display current-configuration', 'ping 10.0.0.1', 'terminal length 0', 'enable', 'uptime'];
const blocked = ['rel', 'reload', 'cop run st', 'do wr', 'conf t', 'show clock\rreload', 'show run | redirect flash:x', 'show run | append flash:x', 'show x; reload', 'echo; rm -rf ~',
  'sudo reboot', "bash -c 'rm -rf /'", 'debug all', 'clear counters', 'username x privilege 15 secret y', 'aaa new-model', 'show $(reboot)', 'uptime && reboot', 'cle', 'erase startup-config'];
check('read-only commands run without approval', allowed.every(isReadOnly), allowed.filter(c => !isReadOnly(c)).join(' | '));
check('every bypass attempt from the review needs approval', blocked.every(c => !isReadOnly(c)), blocked.filter(isReadOnly).join(' | '));
const leaked = redact('enable secret 9 $9$abc\nusername admin privilege 15 secret 5 $1$xyz\nsnmp-server community S3cr3t RO\n key-string 7 0822455D0A16\n password 7 121A0C0411045D\n crypto isakmp key MyPsk123 address 0.0.0.0\n-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----\n description UPLINK');
check('secrets redacted before output reaches the AI', !/\$9\$abc|\$1\$xyz|S3cr3t|0822455D0A16|121A0C0411045D|MyPsk123|MIIEow/.test(leaked) && /description UPLINK/.test(leaked), leaked.replace(/\n/g, ' / '));

// ---- app ----
fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([{ id: 'srv', name: 'Linux box', folder: 'Lab', kind: 'ssh', host: '127.0.0.1', port: 2222, username: 'qa' }]));
fs.writeFileSync(path.join(PROFILE, 'known_hosts.json'), JSON.stringify({ '127.0.0.1:2222': 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })); // a different (old) key
const env = { ...process.env, TERMHUB_USER_DATA: PROFILE }; delete env.ELECTRON_RUN_AS_NODE; delete env.TERMHUB_QA_TRUST_NEW_HOSTS;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
await page.waitForSelector('body[data-ready]');
const answer = n => app.evaluate(({ dialog }, n) => { globalThis.__dlg = []; dialog.showMessageBox = async (_w, o) => { globalThis.__dlg.push(o.message); return { response: n }; }; }, n);
const dialogs = () => app.evaluate(() => globalThis.__dlg);
const open = s => page.evaluate(s => window.api.open(s).then(r => ({ ok: true, r }), e => ({ ok: false, e: e.message })), s);

// renderer is sandboxed: no Node in the page
check('renderer has no Node.js access (sandbox + contextIsolation)', await page.evaluate(() => typeof require === 'undefined' && typeof process === 'undefined'));

// H2: changed host key → warning; Cancel refuses, password never sent
await answer(0);
let r = await open({ id: 'srv', kind: 'ssh', name: 'Linux box', password: 'qa-pass' });
let d = await dialogs();
check('changed host key → loud warning, connection refused by default', !r.ok && /host key not trusted/i.test(r.e) && /has changed/.test(d[0] || ''), `${r.e} | ${d[0]}`);
await answer(1);
r = await open({ id: 'srv', kind: 'ssh', name: 'Linux box', password: 'qa-pass' });
const kh = JSON.parse(fs.readFileSync(path.join(PROFILE, 'known_hosts.json'), 'utf8'))['127.0.0.1:2222'];
check('explicitly accepting the new key connects and remembers it', r.ok && /^SHA256:/.test(kh) && !kh.startsWith('SHA256:AAAA'), kh);
await answer(1);
r = await open({ id: 'srv', kind: 'ssh', name: 'Linux box', password: 'qa-pass' });
check('known key → connects silently, no prompt', r.ok && (await dialogs()).length === 0);

// new host (TOFU): Cancel refuses, Trust connects
await answer(1);
r = await open({ kind: 'ssh', name: 'adhoc', host: 'localhost', port: 2222, username: 'qa', password: 'qa-pass' });
check('unknown host → first-use prompt; Cancel refuses', !r.ok && /First connection to localhost:2222/.test((await dialogs())[0] || ''), r.e);
await answer(0);
r = await open({ kind: 'ssh', name: 'adhoc', host: 'localhost', port: 2222, username: 'qa', password: 'qa-pass' });
check('unknown host → Trust connects', r.ok);

// M3: a saved session's target cannot be redirected by the caller
r = await open({ id: 'srv', kind: 'ssh', name: 'Linux box', host: 'evil.invalid', port: 1, password: 'qa-pass' });
check('saved session ignores a caller-supplied host (no password redirection)', r.ok, r.e || '');

// H3: no new windows, no navigation away from the app
await page.evaluate(() => { window.open('https://example.com/'); window.open('file:///C:/Windows/win.ini'); });
await page.waitForTimeout(800);
check('window.open never creates an app window', app.windows().length === 1, String(app.windows().length));
const before = page.url();
await page.evaluate(() => { location.href = 'https://example.com/'; }).catch(() => {});
await page.waitForTimeout(800);
check('navigation away from the app is blocked', page.url() === before, page.url());

// M2: VNC bridge needs the random path token and the app's origin
const v = await open({ kind: 'vnc', name: 'vnc', host: '127.0.0.1', port: 15900 });
const tryWs = (url, origin) => new Promise(res => { const ws = new WebSocket(url, { origin }); ws.on('open', () => { ws.close(); res(true); }); ws.on('error', () => res(false)); ws.on('unexpected-response', () => res(false)); });
const base = v.r.wsUrl.replace(/\/[^/]+$/, '');
check('VNC bridge rejects connections without the token', !(await tryWs(base + '/', 'file://')));
check('VNC bridge rejects web-page origins even with the token', !(await tryWs(v.r.wsUrl, 'https://evil.example')));

// L1: control API refuses browser-originated requests
const ctl = JSON.parse(fs.readFileSync(path.join(PROFILE, 'control.json'), 'utf8'));
const call = headers => fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${ctl.token}`, ...headers }, body: JSON.stringify({ method: 'list_sessions', params: {} }) }).then(x => x.status);
check('control API: wrong token → 401', (await fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: '{}' })).status === 401);
check('control API: request carrying a browser Origin → 403', (await call({ origin: 'https://evil.example' })) === 403);
check('control API: local tool with token → 200', (await call({})) === 200);

// M1: re-import with a changed host drops the saved password
const ini = path.join(PROFILE, 'm.ini');
const line = h => `[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\nCore SW=#109#0%${h}%22%admin%%-1%-1%%%%%0%-1%0%%%-1%-1%0%0#MobaFont%10#0# #-1\r\n`;
fs.writeFileSync(ini, line('192.0.2.10'));
await fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method: 'import_mobaxterm', params: { file: ini } }) });
let core = JSON.parse(fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8')).find(s => s.name === 'Core SW');
await page.evaluate(s => window.api.saveSession({ ...s, password: 'saved-pw' }), core);
fs.writeFileSync(ini, line('203.0.113.66'));
await fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method: 'import_mobaxterm', params: { file: ini } }) });
core = JSON.parse(fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8')).find(s => s.name === 'Core SW');
check('re-import that changes the host clears the saved password', core.host === '203.0.113.66' && !core.password);
fs.writeFileSync(ini, '[Bookmarks]\r\nSubRep=\r\nImgNum=42\r\nEvil=#151#14%Ubuntu --exec calc.exe%%Interactive shell%%%0#MobaFont%10#0# #-1\r\n');
const imp = await (await fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method: 'import_mobaxterm', params: { file: ini } }) })).json();
check('ini cannot smuggle extra arguments into a WSL command', imp.result.skipped.some(x => /invalid WSL/.test(x.reason)), JSON.stringify(imp.result.skipped));

// secrets at rest
const raw = fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8');
check('no plaintext passwords on disk', !raw.includes('saved-pw') && !raw.includes('qa-pass'));

await app.close();
const failed = results.filter(x => !x.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

// End-to-end QA: drives the real Electron UI with Playwright and exercises the MCP server.
// Requires qa/test-servers.mjs running. Usage: node qa/e2e.mjs
import { _electron as electron } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = path.join(ROOT, 'qa', 'screenshots'); fs.mkdirSync(OUT, { recursive: true });
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-profile-'));
const results = [];
setTimeout(() => { console.log('WATCHDOG: e2e exceeded 6 minutes'); fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2)); process.exit(2); }, 360000).unref();
const step = (name, p, ms = 20000) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`step timeout: ${name}`)), ms))]);
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// Demo MobaXterm.ini with 520 SSH sessions in 26 folders + 7 serial consoles (no real data)
const DEMO_INI = path.join(PROFILE, 'demo-MobaXterm.ini');
{
  const lines = ['[Bookmarks]', 'SubRep=', 'ImgNum=42', ''];
  const folders = ['Cyber', ...Array.from({ length: 25 }, (_, i) => `Site-${String(i + 1).padStart(2, '0')}`)];
  folders.forEach((f, fi) => {
    lines.push(`[Bookmarks_${fi + 1}]`, `SubRep=${f}`, 'ImgNum=41');
    for (let i = 1; i <= 20; i++) lines.push(`${f}-SW-${String(i).padStart(2, '0')}=#109#0%10.${fi + 1}.${i}.1%22%netops%%-1%-1%%%%%0%-1%0%%%-1%-1%0%0#MobaFont%10#0# #-1`);
    lines.push('');
  });
  lines.push('[Bookmarks_27]', 'SubRep=Lab', 'ImgNum=41');
  for (let i = 1; i <= 7; i++) lines.push(`Console ${i}=#131#8%${i}%9600%3%0%0%0%2%COM${i}#MobaFont%10#0# #-1`);
  fs.writeFileSync(DEMO_INI, lines.join('\r\n') + '\r\n');
}
const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_MOBA_INI: DEMO_INI, TERMHUB_SECURECRT_DIR: path.join(ROOT, 'qa', 'fixtures', 'securecrt') }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
const shot = n => page.screenshot({ path: path.join(OUT, n + '.png') });
const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await termText(); if (re.test(t)) return t; await page.waitForTimeout(150); } return await termText(); };
const tabsTitles = () => page.$$eval('.tab .ttl', els => els.map(e => e.textContent));
await shot('01-empty');
check('app window opens', true);

async function newSession(f) {
  await page.click('#btn-new');
  await page.selectOption('select[name=kind]', f.kind);
  for (const [k, v] of Object.entries(f)) if (k !== 'kind') await page.fill(`[name=${k}]`, String(v));
}

// ---- SSH + SFTP ----
await newSession({ kind: 'ssh', name: 'QA SSH', folder: 'Lab', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass' });
await shot('02-session-dialog');
await page.click('#dlg-connect');
let t = await waitTerm(/qa@testbox>/);
check('SSH connects and shows remote prompt', /qa@testbox>/.test(t));
await page.click('.pane.active .term'); await page.keyboard.type('echo hello-qa\r');
t = await waitTerm(/hello-qa[\s\S]*hello-qa/);
check('SSH typed command round-trips', (t.match(/hello-qa/g) || []).length >= 2);
check('SFTP panel hidden until 📁 Files is clicked', !(await page.$('.pane.active .sftp')) && await page.isEnabled('#btn-files'));
await page.click('#btn-files');
await page.waitForSelector('.pane.active .sftp li:has-text("hello.txt")', { timeout: 8000 }).then(() => check('SFTP panel lists remote files', true), () => check('SFTP panel lists remote files', false));
await page.dblclick('.pane.active .sftp li:has-text("logs")');
await page.waitForSelector('.pane.active .sftp li:has-text("app.log")', { timeout: 5000 }).then(() => check('SFTP folder navigation', true), () => check('SFTP folder navigation', false));
const cwd = await page.textContent('.pane.active .sftp .cwd'); check('SFTP shows cwd /logs', cwd === '/logs', cwd);
await shot('03-ssh-sftp');
check('saved session visible inside its (auto-opened) folder', await page.isVisible('#tree .fold[data-path="Lab"] .sess:has-text("QA SSH")'));

// ---- Telnet ----
await newSession({ kind: 'telnet', name: 'QA Router', folder: 'Lab', host: '127.0.0.1', port: 2323 });
await page.click('#dlg-connect');
t = await waitTerm(/router>/);
check('Telnet connects (IAC negotiation handled)', /QA telnet router/.test(t) && !/[�]/.test(t));
await page.click('.pane.active .term'); await page.keyboard.type('show version\r');
t = await waitTerm(/QA-OS 1\.0/); check('Telnet command output', /QA-OS 1\.0/.test(t));

// ---- Local shell ----
await page.click('#btn-local');
t = await waitTerm(/PS .*>/, 15000); check('Local shell (PowerShell via PTY) starts', /PS .*>/.test(t));
await page.click('.pane.active .term'); await page.keyboard.type('echo local-ok\r');
t = await waitTerm(/local-ok[\s\S]*local-ok/); check('Local shell runs command', (t.match(/local-ok/g) || []).length >= 2);
await shot('04-local');

// ---- Multi-exec ----
await page.check('#multiexec');
await page.click('.pane.active .term'); await page.keyboard.type('echo multi-ok\r');
await page.waitForTimeout(2000);
await page.uncheck('#multiexec');
const multi = {};
for (const name of ['QA SSH', 'QA Router', 'Local shell']) { await page.click(`.tab:has-text("${name}")`); multi[name] = /multi-ok/.test(await waitTerm(/multi-ok/, 3000)); }
check('Multi-exec sends to all terminal tabs', Object.values(multi).every(Boolean), JSON.stringify(multi));
await page.click('.tab:has-text("QA SSH")'); await shot('05-multiexec-ssh-tab');

// ---- VNC ----
await newSession({ kind: 'vnc', name: 'QA VNC', folder: 'Lab', host: '127.0.0.1', port: 15900 });
await page.click('#dlg-connect');
await page.waitForFunction(() => document.querySelector('#status').textContent.includes('VNC connected'), null, { timeout: 10000 })
  .then(() => check('VNC connects through WebSocket bridge (noVNC)', true), () => check('VNC connects through WebSocket bridge (noVNC)', false, 'status: ' + ''));
await page.waitForTimeout(800);
const px = await page.evaluate(() => { const c = document.querySelector('.pane.active canvas'); if (!c) return null; const g = c.getContext('2d'); return [...g.getImageData(c.width - 5, c.height - 5, 1, 1).data]; });
check('VNC framebuffer rendered', !!px && px[2] > 100, JSON.stringify(px));
await shot('06-vnc');

// ---- error paths ----
await newSession({ kind: 'ssh', name: 'Bad password', folder: 'Lab', host: '127.0.0.1', port: 2222, username: 'qa', password: 'wrong' });
await page.click('#dlg-connect');
// a failed login now offers a retry prompt; Cancel gives up and shows the error in the tab
await page.waitForSelector('dialog[open] input.ask[type=password]', { timeout: 30000 });
check('SSH auth failure offers a retry prompt', /Login failed/.test(await page.textContent('dialog[open] p')));
await page.click('dialog[open] button[type=button]');
await page.waitForSelector('.pane.active .info', { timeout: 30000 });
check('SSH auth failure shown to user', /authentication/i.test(await page.textContent('.pane.active .info')), await page.textContent('.pane.active .info'));
await newSession({ kind: 'serial', name: 'Bogus COM', folder: 'Lab', serialPath: 'COM99' });
await page.click('#dlg-connect');
await page.waitForSelector('.pane.active .info', { timeout: 10000 });
check('Serial open error shown to user', /failed/i.test(await page.textContent('.pane.active .info')), await page.textContent('.pane.active .info'));

// ---- real serial port (open/close only; nothing is written to the attached device) ----
await page.click('#btn-new'); await page.selectOption('select[name=kind]', 'serial');
const ports = await page.$$eval('#ports option', o => o.map(x => x.value));
check('serial port list populated in session dialog', ports.length > 0, ports.join(','));
await page.fill('[name=name]', 'Console COM6'); await page.fill('[name=folder]', 'Lab'); await page.fill('[name=serialPath]', 'COM6');
await page.selectOption('[name=baudRate]', '9600');
await page.click('#dlg-connect');
await page.waitForFunction(() => /Console COM6: (connected|failed)/.test(document.querySelector('#status').textContent), null, { timeout: 10000 }).catch(() => {});
const serialStatus = await page.textContent('#status'); const serialBanner = await termText().catch(() => '');
const serialOk = /Console COM6: connected/.test(serialStatus);
check('real COM6 opens at 9600 8N1 (or clear in-use error)', serialOk || /Console COM6: failed/.test(serialStatus),
  serialOk ? `connected; terminal: ${JSON.stringify(serialBanner.trim().slice(0, 80))}` : await page.textContent('.pane.active .info').catch(() => serialStatus));
if (serialOk) {
  check('BREAK button enabled on serial tab', !(await page.isDisabled('#btn-break')));
  await shot('08-serial-com6');
  await page.click('.tab.active .x');
}
await page.click('.tab:has-text("QA SSH")');
check('BREAK button disabled on non-serial tab', await page.isDisabled('#btn-break'));

// ---- MobaXterm import (UI button) from a generated demo MobaXterm.ini (TERMHUB_MOBA_INI); never the real config ----
await page.click('#btn-import');
await page.waitForFunction(() => /Imported from|cancelled/.test(document.querySelector('#status').textContent), null, { timeout: 20000 }).catch(() => {});
const imp = await page.textContent('#status');
const impN = Number((imp.match(/(\d+) new/) || [])[1] || 0);
check('Import MobaXterm (520-session demo config) via UI', impN >= 500, imp);
check('imported serial consoles present', /\d+ serial/.test(imp), imp);
const treeCount = await page.$$eval('#tree .sess', e => e.length);
check('sidebar shows imported sessions', treeCount >= 500, String(treeCount));
await page.click('#btn-import'); await page.waitForTimeout(1500);
check('re-import is idempotent (no duplicates)', /0 new/.test(await page.textContent('#status')) && (await page.$$eval('#tree .sess', e => e.length)) === treeCount);
await shot('09-imported');

// ---- SecureCRT import (UI button) from a synthetic fixture folder (TERMHUB_SECURECRT_DIR) ----
await page.click('#btn-import-crt');
await page.waitForFunction(() => /Imported from .*SecureCRT|securecrt|fixtures/i.test(document.querySelector('#status').textContent), null, { timeout: 20000 }).catch(() => {});
const crt = await page.textContent('#status');
check('Import SecureCRT (fixture folder) via UI', /3 new/.test(crt) && /1 ssh/.test(crt) && /1 telnet/.test(crt) && /1 serial/.test(crt) && /1 skipped/.test(crt), crt);
await page.click('#btn-import-crt'); await page.waitForTimeout(1500);
check('SecureCRT re-import is idempotent', /0 new, 3 updated/.test(await page.textContent('#status')), await page.textContent('#status'));

// ---- collapsible folder tree ----
const visibleSess = () => page.$$eval('#tree .sess', els => els.filter(e => e.offsetParent !== null).length);
const topFolders = await page.$$eval('#tree > .fold', els => els.map(e => e.dataset.path));
check('imported folders start collapsed', (await visibleSess()) < 20 && topFolders.length >= 5, `visible sessions: ${await visibleSess()}, top folders: ${topFolders.length}`);
const cyber = '#tree > .fold[data-path="Cyber"]';
const cyberCount = Number(await page.textContent(`${cyber} > .fhead .cnt`));
await page.click(`${cyber} > .fhead`);
const cyberVisible = await page.$$eval(`${cyber} > .kids > .sess`, els => els.filter(e => e.offsetParent !== null).length);
check('click folder expands it; badge = its session count', cyberVisible > 0 && cyberVisible <= cyberCount && await page.isVisible(`${cyber}.open`), `badge ${cyberCount}, shown ${cyberVisible}`);
await shot('10-tree-folder-open');
await page.click(`${cyber} > .fhead`);
check('click again collapses it', !(await page.isVisible(`${cyber} > .kids .sess`)));
await page.fill('#filter', '10.7.');
await page.waitForTimeout(300);
const fVisible = await visibleSess(); const info = await page.textContent('#tree-info');
check('filter auto-expands matching folders only', fVisible > 0 && fVisible === Number(info.split(' ')[0]) && /of \d+ sessions/.test(info), `${info}; visible ${fVisible}`);
await shot('11-tree-filtered');
await page.press('#filter', 'Escape');
check('Esc clears filter and restores collapsed state', (await page.inputValue('#filter')) === '' && (await visibleSess()) < 20);
await page.click('#btn-expand'); const allOpen = await visibleSess();
check('expand all shows every session', allOpen === treeCount + 3, `${allOpen}/${treeCount + 3} (incl. 3 SecureCRT fixture sessions)`);
await page.click('#btn-collapse');
check('collapse all hides every session', (await visibleSess()) === 0);
await page.click(`${cyber} > .fhead`);

// ---- resizable sidebar ----
const w0 = await page.$eval('#sidebar', e => e.offsetWidth);
const sb = await page.$('#splitter'); const bb = await sb.boundingBox();
await page.mouse.move(bb.x + 2, bb.y + 200); await page.mouse.down();
await page.mouse.move(bb.x + 152, bb.y + 200, { steps: 8 }); await page.mouse.up();
const w1 = await page.$eval('#sidebar', e => e.offsetWidth);
check('sidebar resizes by dragging the edge', w1 - w0 > 120, `${w0}px → ${w1}px`);
await shot('13-sidebar-wide');

// ---- credential storage ----
const store = fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8');
check('passwords not stored in plaintext', !store.includes('qa-pass') && /"password": "enc:/.test(store));

// ---- edit + delete via sidebar ----
await page.fill('#filter', 'Bogus COM'); await page.waitForTimeout(200);
await page.hover('#tree .sess:has-text("Bogus COM")');
await page.click('#tree .sess:has-text("Bogus COM") button[title=Delete]');
await page.click('dialog[open] button[value=ok]');
await page.waitForTimeout(300);
check('delete session from sidebar', !(await page.textContent('#tree')).includes('Bogus COM'));
await page.press('#filter', 'Escape');

// ---- AI integration via MCP ----
const mcp = new Client({ name: 'qa', version: '1' });
await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp', 'termhub-mcp.mjs')], env: { ...process.env, TERMHUB_CONTROL_FILE: path.join(PROFILE, 'control.json') } }));
const call = async (name, args = {}) => { const r = await mcp.callTool({ name, arguments: args }); const txt = r.content[0].text; if (r.isError) throw new Error(txt); try { return JSON.parse(txt); } catch { return txt; } };
const tools = (await mcp.listTools()).tools.map(x => x.name);
check('MCP exposes tools', tools.includes('run_command') && tools.includes('sftp_read_file'), tools.join(','));
const sess = await call('list_sessions');
check('MCP list_sessions (no secrets)', sess.some(s => s.name === 'QA SSH') && !JSON.stringify(sess).includes('enc:'));
const o = await call('open_session', { name: 'qa ssh' });
check('MCP open_session opens SSH', !!o.connId && /qa@testbox/.test(o.banner || ''), (o.banner || '').slice(-60));
await page.waitForTimeout(500);
check('AI-opened tab visible in UI', (await tabsTitles()).some(x => x.startsWith('🤖 QA SSH')), JSON.stringify(await tabsTitles()));
const rc = await call('run_command', { connId: o.connId, command: 'echo mcp-ok && exit /b 3' });
check('MCP run_command returns stdout + exit code', /mcp-ok/.test(rc.stdout) && rc.exitCode === 3, JSON.stringify(rc));
const ls = await call('sftp_list', { connId: o.connId, path: '/' });
check('MCP sftp_list', ls.entries.some(e => e.name === 'hello.txt'));
await call('sftp_write_file', { connId: o.connId, path: '/from-ai.txt', content: 'written by ai\n' });
const rf = await call('sftp_read_file', { connId: o.connId, path: '/from-ai.txt' });
check('MCP sftp write+read', rf.content === 'written by ai\n');
const si = await call('send_input', { connId: o.connId, data: 'echo interactive-ok\r' });
check('MCP send_input on interactive shell', /interactive-ok/.test(si.output), si.output.slice(-80));
const tel = await call('open_session', { name: 'QA Router' });
check('MCP open_session returns device prompt', tel.prompt === 'router>', JSON.stringify(tel.prompt));
let tr = await call('run_command', { connId: tel.connId, command: 'show version' });
check('MCP run_command on device (prompt-wait)', /QA-OS 1\.0/.test(tr.output) && tr.prompt === 'router>', JSON.stringify(tr));
tr = await call('run_command', { connId: tel.connId, command: 'enable' });
check('MCP enable → privileged prompt', tr.prompt === 'router#', tr.prompt);
let t0 = Date.now(); tr = await call('run_command', { connId: tel.connId, command: 'show running-config' });
check('MCP auto-pages --More-- (full config, no pager text)', /10\.0\.59\.0/.test(tr.output) && !/More/.test(tr.output) && tr.prompt === 'router#', `${Date.now() - t0}ms, ${tr.output.length} chars`);
const cfgOk = await call('send_config_lines', { connId: tel.connId, lines: ['interface GigabitEthernet0/2', 'description AI-configured uplink', 'ip address 192.168.50.1 255.255.255.0', 'no shutdown'] });
check('MCP send_config_lines applies config', cfgOk.ok === true && cfgOk.transcript.length === 6, JSON.stringify(cfgOk.transcript.map(x => x.line)));
tr = await call('run_command', { connId: tel.connId, command: 'show run' });
const blk = tr.output.slice(tr.output.indexOf('interface GigabitEthernet0/2')).split('\n').slice(0, 4);
check('config visible in show run', blk[1] === ' description AI-configured uplink' && blk[2] === ' ip address 192.168.50.1 255.255.255.0' && blk[3] === ' no shutdown', JSON.stringify(blk));
const cfgBad = await call('send_config_lines', { connId: tel.connId, lines: ['interface GigabitEthernet0/3', 'ip adress 1.1.1.1 255.0.0.0', 'no shutdown'] });
check('MCP send_config_lines stops at rejected line + exits config', cfgBad.ok === false && cfgBad.failedLine === 'ip adress 1.1.1.1 255.0.0.0' && !cfgBad.transcript.some(x => x.line === 'no shutdown'), JSON.stringify({ ok: cfgBad.ok, failedLine: cfgBad.failedLine }));
tr = await call('run_command', { connId: tel.connId, command: 'write memory' });
check('back at privileged prompt after failure; write memory works', /\[OK\]/.test(tr.output) && tr.prompt === 'router#', tr.prompt);
const ro = await call('read_output', { connId: tel.connId, tailChars: 200 });
check('MCP read_output', /router#/.test(ro.output));
const brk = await mcp.callTool({ name: 'send_break', arguments: { connId: tel.connId } });
check('send_break refuses non-serial connection', brk.isError && /serial/.test(brk.content[0].text));
const sp = await call('list_serial_ports');
check('MCP list_serial_ports', Array.isArray(sp) && sp.some(p => p.path === 'COM6'), sp.map(p => `${p.path}:${p.manufacturer ?? ''}`).join(', '));
const im = await call('import_mobaxterm', { file: path.join(ROOT, 'qa', 'fixtures', 'MobaXterm.ini') });
const fx = (await call('list_sessions')).filter(s => s.folder === 'DC / Jakarta' || (s.folder === 'MobaXterm' && s.name === 'Core SW'));
const by = Object.fromEntries(fx.map(s => [s.name, s]));
check('MCP import_mobaxterm (fixture) counts', im.added === 7 && im.skipped.length === 1, JSON.stringify({ added: im.added, skipped: im.skipped, byKind: im.byKind }));
check('import: SSH host/port/user/key + nested folder', by['Edge RTR']?.host === '10.2.2.2' && by['Edge RTR'].port === 2222 && by['Edge RTR'].username === 'ops' && /\.ssh\\id_rsa$/.test(by['Edge RTR'].privateKeyPath || '') && by['Core SW']?.port === 22, JSON.stringify(by['Edge RTR']));
check('import: serial COM6 custom-speed 9600 8N1', by['Console CH340']?.serialPath === 'COM6' && by['Console CH340'].baudRate === 9600 && by['Console CH340'].dataBits === 8 && by['Console CH340'].parity === 'none' && by['Console CH340'].stopBits === 1, JSON.stringify(by['Console CH340']));
check('import: serial 115200 + RTS/CTS + even parity', by['Console 115k']?.baudRate === 115200 && by['Console 115k'].flowControl === 'rtscts' && by['Console 115k'].parity === 'even' && by['Console 115k'].serialPath === 'COM3', JSON.stringify(by['Console 115k']));
check('import: RDP / telnet / WSL', by['Jump RDP']?.kind === 'rdp' && by['Jump RDP'].username === 'administrator' && by['Old switch']?.kind === 'telnet' && by['WSL Ubuntu']?.shell === 'wsl.exe -d Ubuntu', JSON.stringify([by['Jump RDP']?.kind, by['Old switch']?.kind, by['WSL Ubuntu']?.shell]));
const conns = await call('list_connections');
check('MCP list_connections includes user tabs', conns.length >= 5, String(conns.length));
await call('close_connection', { connId: tel.connId });
let unauth = await fetch(`http://127.0.0.1:${JSON.parse(fs.readFileSync(path.join(PROFILE, 'control.json'))).port}/rpc`, { method: 'POST', body: '{"method":"list_sessions"}' });
check('control API rejects requests without token', unauth.status === 401);
await page.click('.tab:has-text("🤖 QA SSH")'); await page.waitForTimeout(400);
await shot('07-ai-tab');
await mcp.close();

// ---- imported SSH session without password asks once, then saves it encrypted ----
await page.fill('#filter', 'Core SW'); await page.waitForTimeout(300);
const coreSW = await page.$('#tree .sess:has-text("Core SW")');
await coreSW.dblclick();
await page.waitForSelector('dialog[open] input.ask[type=password]', { timeout: 5000 }).then(() => check('imported SSH session prompts for password', true), () => check('imported SSH session prompts for password', false));
await page.fill('dialog[open] input.ask', 'test-secret'); await page.keyboard.press('Enter');
await page.waitForTimeout(1500);
check('prompted password stored encrypted', !fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8').includes('test-secret'));

// ---- open folders are remembered across restarts (reload the window) ----
await page.fill('#filter', '');
await page.reload(); await page.waitForSelector('#tree .fold');
await page.waitForTimeout(500);
check('sidebar width remembered after reload', Math.abs((await page.$eval('#sidebar', e => e.offsetWidth)) - w1) <= 2);
check('open folder state remembered after reload',await page.isVisible('#tree > .fold[data-path="Cyber"].open') && !(await page.isVisible('#tree > .fold[data-path="ENG"].open')));
await shot('12-tree-after-reload');

await app.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
process.exit(failed.length ? 1 : 0);

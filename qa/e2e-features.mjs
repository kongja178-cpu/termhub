// QA for: session logging, jump host, port-forward tunnels, snippets, keyword highlighting, settings, portable mode.
// Needs qa/test-servers.mjs running (SSH 2222 with direct-tcpip, telnet 2323).
import { _electron as electron } from 'playwright-core';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = path.join(ROOT, 'qa', 'screenshots'); fs.mkdirSync(OUT, { recursive: true });
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-feat-'));
const LOGDIR = path.join(PROFILE, 'logs-test');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 300000).unref();

const baseEnv = () => { const e = { ...process.env }; delete e.ELECTRON_RUN_AS_NODE; e.TERMHUB_NO_AI = '1'; e.TERMHUB_QA_TRUST_NEW_HOSTS = '1'; return e; };
let app = await electron.launch({ ...LAUNCH, env: { ...baseEnv(), TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1' } });
let page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
const shot = n => page.screenshot({ path: path.join(OUT, n + '.png') });
const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await page.waitForTimeout(150); } return false; };
async function newSession(f, connect = true) {
  await page.click('#btn-new');
  await page.selectOption('select[name=kind]', f.kind);
  for (const [k, v] of Object.entries(f)) {
    if (k === 'kind') continue;
    if (k === 'jumpSessionId') { await page.selectOption('select[name=jumpSessionId]', { label: v }); continue; }
    if (v === true) { await page.check(`[name=${k}]`); continue; }
    await page.fill(`[name=${k}]`, String(v));
  }
  await page.click(connect ? '#dlg-connect' : '#dlg-save');
}

// ---- settings dialog ----
await page.click('#btn-settings'); await page.waitForSelector('#dlg-settings[open]');
check('settings: auto-log off and highlighting on by default', !(await page.isChecked('#set-autolog')) && await page.isChecked('#set-highlight'));
check('settings: default log folder is Documents\\TermHub\\logs', /TermHub[\\/]logs$/.test(await page.inputValue('#set-logdir')), await page.inputValue('#set-logdir'));
await page.evaluate(d => { document.querySelector('#set-logdir').value = d; }, LOGDIR); // Browse… uses a native dialog
await shot('30-settings');
await page.click('#set-save');
await page.waitForFunction(() => /Settings saved/.test(document.querySelector('#status').textContent), null, { timeout: 5000 }).catch(() => {});
check('settings saved to profile', JSON.parse(fs.readFileSync(path.join(PROFILE, 'settings.json'), 'utf8')).logDir === LOGDIR);

// ---- manual session logging ----
await newSession({ kind: 'telnet', name: 'Router A', folder: 'Lab', host: '127.0.0.1', port: 2323 });
await waitTerm(/router>/);
check('Log button enabled on a terminal tab', !(await page.isDisabled('#btn-log')));
await page.click('#btn-log'); await page.waitForTimeout(300);
check('Log button shows recording state', /Logging/.test(await page.textContent('#btn-log')));
await page.click('.pane.active .term'); await page.keyboard.type('show version\r');
await waitTerm(/QA-OS/);
await page.click('#btn-log'); await page.waitForTimeout(400);
const logs1 = fs.existsSync(LOGDIR) ? fs.readdirSync(LOGDIR) : [];
const f1 = logs1.find(f => /^Router_A_\d{8}_\d{6}\.log$/.test(f));
const c1 = f1 ? fs.readFileSync(path.join(LOGDIR, f1), 'utf8') : '';
check('log file named <session>_YYYYMMDD_HHMMSS.log', !!f1, logs1.join(','));
check('log contains the session output (incl. what was on screen before)', /User Access Verification/.test(c1) && /QA-OS 1\.0/.test(c1));
check('log is plain text (no ANSI escape codes)', c1.length > 0 && !/\x1b/.test(c1));

// ---- per-session "always log" ----
await newSession({ kind: 'telnet', name: 'Router Logged', folder: 'Lab', host: '127.0.0.1', port: 2323, logToFile: true });
check('auto-log session announces its log file', await waitTerm(/logging to .*Router_Logged_/));
check('Log button already on for auto-logged tab', /Logging/.test(await page.textContent('#btn-log')));

// ---- keyword highlighting ----
await page.click('.pane.active .term'); await page.keyboard.type('bogus cmd\r');
await waitTerm(/Invalid input/);
await page.keyboard.type('show version\r'); await waitTerm(/QA-OS[\s\S]*QA-OS|uptime/);
const colours = await page.evaluate(() => {
  const spans = [...document.querySelectorAll('.pane.active .xterm-rows span')];
  const find = re => spans.filter(s => re.test(s.textContent)).map(s => s.className).join(' ');
  return { invalid: find(/^Invalid$/) }; });
check('errors highlighted red ("% Invalid input")', /xterm-fg-9\b/.test(colours.invalid), colours.invalid);
await shot('31-highlight');

// ---- SSH jump host ----
await newSession({ kind: 'ssh', name: 'Bastion', folder: 'Jump', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass' }, false);
await page.waitForTimeout(300);
await newSession({ kind: 'ssh', name: 'Behind Bastion', folder: 'Jump', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass', jumpSessionId: 'Bastion (127.0.0.1)' });
check('SSH through jump host reaches the target shell', await waitTerm(/qa@testbox>/, 15000));
check('jump host shown in status bar and tab tooltip', /Connected via jump host/.test(await page.textContent('#status')) && /jump host/.test(await page.getAttribute('.tab.active', 'title') || ''));
const saved = JSON.parse(fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8'));
check('jump host saved on the session', !!saved.find(s => s.name === 'Behind Bastion')?.jumpSessionId);
await shot('32-jumphost');

// ---- SSH local port forward ----
await newSession({ kind: 'ssh', name: 'Tunnel Box', folder: 'Jump', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass', tunnels: '12323:127.0.0.1:2323' });
const t0 = Date.now();
await page.waitForFunction(() => /Tunnel Box: (connected|failed)/.test(document.querySelector('#status').textContent), null, { timeout: 40000 }).catch(() => {});
console.log(`   (tunnel session settled after ${Date.now() - t0} ms: ${await page.textContent('#status')} | pane: ${(await page.textContent('.pane.active')).slice(0, 120)})`);
await waitTerm(/qa@testbox>/, 15000);
check('tunnel listed in status bar and tab tooltip', /127\.0\.0\.1:12323 → 127\.0\.0\.1:2323/.test(await page.textContent('#status')) && /12323/.test(await page.getAttribute('.tab.active', 'title') || ''), await page.textContent('#status'));
const banner = await new Promise(res => { const s = net.connect(12323, '127.0.0.1'); let b = ''; s.on('data', d => { b += d; if (/router>/.test(b)) { s.destroy(); res(b); } }); s.on('error', e => res('ERR ' + e.message)); setTimeout(() => { s.destroy(); res(b); }, 5000); });
check('traffic flows through the tunnel (reached telnet router via SSH)', /QA telnet router/.test(banner), JSON.stringify(banner.slice(0, 60)));
await page.click('.tab.active .x'); await page.waitForTimeout(800);
const closed = await new Promise(res => { const s = net.connect(12323, '127.0.0.1'); s.on('connect', () => { s.destroy(); res(false); }); s.on('error', () => res(true)); });
check('tunnel port is released when the tab closes', closed);
await newSession({ kind: 'ssh', name: 'Bad Tunnel', folder: 'Jump', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass', tunnels: 'nonsense' });
await page.waitForSelector('.pane.active .info', { timeout: 8000 });
check('invalid tunnel spec gives a clear error', /Bad tunnel "nonsense"/.test(await page.textContent('.pane.active .info')));

// ---- snippets ----
await page.click('#btn-snip');
check('snippet menu opens (empty state)', /No snippets yet/.test(await page.textContent('#snip-menu')));
await page.click('#snip-menu button:has-text("Manage snippets")');
await page.fill('#snip-name', 'Version check'); await page.fill('#snip-text', 'enable\nshow version');
await page.click('#snip-add');
await page.fill('#snip-name', 'Uptime'); await page.fill('#snip-text', 'show version');
await page.click('#snip-add');
check('snippets saved', (await page.$$('#snip-list li')).length === 2);
await shot('33-snippets-manage');
await page.click('#dlg-snip button[data-close=close]');
await page.click('.tab:has-text("Router A")'); await page.waitForTimeout(300);
await page.click('#btn-snip'); await page.click('#snip-menu button:has-text("Version check")');
check('multi-line snippet runs line by line on the active tab', await waitTerm(/router#show version[\s\S]*QA-OS 1\.0[\s\S]*router#\s*$/m, 8000));
await page.check('#multiexec');
await page.click('#btn-snip'); await page.click('#snip-menu button:has-text("Uptime")');
await page.waitForTimeout(1500); await page.uncheck('#multiexec');
await page.click('.tab:has-text("Router Logged")'); await page.waitForTimeout(300);
const rl = await termText();
check('snippet + multi-exec reaches every terminal tab', (rl.match(/QA-OS 1\.0/g) || []).length >= 2);
check('snippets persist in settings', JSON.parse(fs.readFileSync(path.join(PROFILE, 'settings.json'), 'utf8')).snippets.length === 2);

// ---- turning highlighting off ----
await page.click('#btn-settings'); await page.uncheck('#set-highlight'); await page.click('#set-save');
await page.click('.pane.active .term'); await page.keyboard.type('another bad\r'); await waitTerm(/another bad[\s\S]*Invalid input/);
const plain = await page.evaluate(() => [...document.querySelectorAll('.pane.active .xterm-rows > div')].filter(r => /Invalid input/.test(r.textContent)).at(-1)?.innerHTML ?? '');
check('highlighting can be switched off', !/xterm-fg-9/.test(plain), plain.slice(0, 120));
await app.close();

// ---- portable mode ----
const APPDIR = process.env.TERMHUB_EXE ? path.dirname(process.env.TERMHUB_EXE) : ROOT; // portable flag sits next to the exe
const flag = path.join(APPDIR, 'portable'), dataDir = path.join(APPDIR, 'data');
const hadData = fs.existsSync(dataDir);
try {
  fs.writeFileSync(flag, '');
  app = await electron.launch({ ...LAUNCH, env: baseEnv() });
  page = await app.firstWindow(); await page.waitForSelector('body[data-ready]');
  await page.click('#btn-settings'); await page.waitForSelector('#dlg-settings[open]');
  const info = await page.textContent('#set-data');
  check('portable flag file → data stored next to the app', /Portable mode/.test(info) && info.includes(dataDir), info);
  check('portable mode logs go to ./data/logs', (await page.inputValue('#set-logdir')) === path.join(dataDir, 'logs'));
  await app.close();
} finally {
  fs.rmSync(flag, { force: true });
  if (!hadData) fs.rmSync(dataDir, { recursive: true, force: true });
}

const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

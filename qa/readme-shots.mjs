// Captures the README screenshots into docs/screenshots using demo data only (documentation IP ranges,
// made-up names). Needs qa/test-servers.mjs running. The AI panel uses a mock Claude (qa/mock-anthropic.mjs) by default; run with SHOTS_AI=deepseek to use qa/mock-deepseek.mjs instead.
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = process.env.SHOTS_OUT || path.join(ROOT, 'docs', 'screenshots'); fs.mkdirSync(OUT, { recursive: true });
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-shots-'));
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 180000).unref();

const ssh = (name, folder, host) => ({ id: name, name, folder, kind: 'ssh', host, port: 22, username: 'netops' });
fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([
  { id: 'core', name: 'CORE-RTR-01', folder: 'Core', kind: 'telnet', host: '127.0.0.1', port: 2323 },
  ssh('CORE-RTR-02', 'Core', '192.0.2.2'), ssh('CORE-SW-01', 'Core', '192.0.2.11'), ssh('CORE-SW-02', 'Core', '192.0.2.12'),
  ssh('JKT-RTR-01', 'Branches / Jakarta', '198.51.100.1'), ssh('JKT-SW-01', 'Branches / Jakarta', '198.51.100.11'), ssh('JKT-SW-02', 'Branches / Jakarta', '198.51.100.12'),
  ssh('BDG-RTR-01', 'Branches / Bandung', '198.51.100.65'), ssh('BDG-SW-01', 'Branches / Bandung', '198.51.100.75'),
  ssh('SBY-RTR-01', 'Branches / Surabaya', '198.51.100.129'),
  ssh('DC-FW-01', 'Datacenter', '203.0.113.1'), ssh('DC-LB-01', 'Datacenter', '203.0.113.5'), ssh('DC-SW-SPINE-01', 'Datacenter', '203.0.113.21'), ssh('DC-SW-LEAF-01', 'Datacenter', '203.0.113.31'),
  { id: 'con', name: 'Console cable (COM3)', folder: 'Lab', kind: 'serial', serialPath: 'COM3', baudRate: 9600 },
  { id: 'jump', name: 'Bastion', folder: 'Lab', kind: 'ssh', host: '203.0.113.200', port: 22, username: 'netops' },
  { id: 'rdp', name: 'Jump desktop', folder: 'Lab', kind: 'rdp', host: '203.0.113.201', port: 3389 },
]));
fs.writeFileSync(path.join(PROFILE, 'credentials.json'), JSON.stringify([
  { id: 'c1', name: 'noc-team', username: 'netops' }, { id: 'c2', name: 'tacacs-admin', username: 'admin' }]));
fs.writeFileSync(path.join(PROFILE, 'settings.json'), JSON.stringify({ autoLog: false, highlight: true, logDir: 'D:\\TermHub\\logs', snippets: [
  { id: 's1', name: 'Interface status', text: 'terminal length 0\nshow ip interface brief' },
  { id: 's2', name: 'Uplink health', text: 'show interfaces Gi0/1 | include rate|errors' },
  { id: 's3', name: 'Save config', text: 'write memory' }] }));

const LOG = path.join(os.tmpdir(), 'termhub-shots-mock.jsonl');
const CLAUDE = (process.env.SHOTS_AI || 'claude') !== 'deepseek';
const mock = spawn(process.execPath, [path.join(ROOT, 'qa', CLAUDE ? 'mock-anthropic.mjs' : 'mock-deepseek.mjs')], { cwd: ROOT, env: { ...process.env, MOCK_LOG: LOG, MOCK_DEVICE: 'CORE-RTR-01', MOCK_IFACE: 'GigabitEthernet0/6', MOCK_DESC: 'UPLINK-ISP-B' }, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));
const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_DEEPSEEK_BASE_URL: 'http://127.0.0.1:18082', TERMHUB_ANTHROPIC_BASE_URL: 'http://127.0.0.1:18081' };
delete env.ELECTRON_RUN_AS_NODE; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
await page.waitForSelector('#tree .fold');
await page.setViewportSize({ width: 1500, height: 860 });
const shot = async n => { await page.waitForTimeout(400); await page.screenshot({ path: path.join(OUT, n + '.png') }); console.log('saved', n); };
const term = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async re => { for (let i = 0; i < 80 && !re.test(await term()); i++) await page.waitForTimeout(150); };

// folders: open Core, Branches, Branches/Jakarta, Lab
for (const f of ['Core', 'Branches', 'Jakarta', 'Datacenter']) await page.click(`#tree .fhead:has(.fname:text-is("${f}"))`);

// 1. overview: Cisco console with highlighted show ip int brief
await page.dblclick('#tree .sess:has-text("CORE-RTR-01")');
await waitTerm(/router>/);
await page.click('.pane.active .term');
await page.keyboard.type('enable\r'); await waitTerm(/router#/);
await page.keyboard.type('show ip interface brief\r'); await waitTerm(/Loopback0/);
await shot('overview');

// 2. snippets menu
await page.click('#btn-snip'); await shot('snippets'); await page.click('#btn-snip');

// 3. AI assistant (mock Claude by default, or DeepSeek with SHOTS_AI=deepseek) — approval before a config change
await page.click('#btn-claude'); await page.waitForSelector('#cl-provider', { state: 'visible' });
await page.selectOption('#cl-provider', CLAUDE ? 'anthropic' : 'deepseek'); await page.waitForTimeout(300);
await page.fill('#cl-key', 'demo-key'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(300);
await page.click('#cl-new');
await page.fill('#cl-input', 'Check the core router version and set Gi0/6 description UPLINK-ISP-B, no shut');
await page.press('#cl-input', 'Enter');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
await page.evaluate(() => document.querySelectorAll('#cl-log .tool').forEach(d => d.removeAttribute('open')));
await shot('ai-assistant');
await page.click('#cl-log .approve:not(.done) button.ok');
await page.waitForFunction(() => !document.querySelector('#cl-send').hidden, null, { timeout: 30000 });
await shot('ai-assistant-done');
await page.click('#cl-close');

// 4. session dialog (serial console settings)
await page.click('#btn-new'); await page.waitForSelector('#dlg[open]');
await page.selectOption('#form select[name=kind]', 'serial');
await page.fill('#form input[name=name]', 'Branch switch console');
await page.fill('#form input[name=folder]', 'Lab');
await page.fill('#form input[name=serialPath]', 'COM3');
await shot('session-dialog');
await page.click('#form button[data-close=cancel]');

// 5. settings: logging, highlighting, shared credentials
await page.click('#btn-settings'); await page.waitForSelector('#dlg-settings[open]');
await page.waitForSelector('#cred-list li');
await page.evaluate(() => { document.querySelector('#set-data').textContent = 'Data folder: %APPDATA%\\termhub'; });
await shot('settings');

await page.keyboard.press('Escape');

// 6. MCP: an external AI client drives TermHub through the control API; its tab shows up as 🤖
const ctl = JSON.parse(fs.readFileSync(path.join(PROFILE, 'control.json'), 'utf8'));
const rpc = async (method, params) => (await (await fetch(`http://127.0.0.1:${ctl.port}/rpc`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method, params }) })).json()).result;
const conn = await rpc('open_session', { name: 'CORE-RTR-01' });
await rpc('run_command', { connId: conn.connId, command: 'show version | include uptime' });
await page.waitForSelector('.tab:has-text("🤖")');
await shot('mcp-ai-tab');

// 7. sessions panel hidden: more room for the terminal
await page.click('#btn-sidebar'); await shot('sidebar-hidden'); await page.click('#btn-sidebar');

// 8. dead session: Reconnect button (unreachable host -> failed tab)
await page.evaluate(() => (document.querySelector('#filter')).focus());
await page.evaluate(() => document.querySelectorAll('.tab').forEach(t => t.querySelector('.x')?.click()));
await page.click('#btn-new'); await page.waitForSelector('#dlg[open]');
await page.selectOption('#form select[name=kind]', 'telnet');
await page.fill('#form input[name=name]', 'Unreachable switch'); await page.fill('#form input[name=host]', '127.0.0.1'); await page.fill('#form input[name=port]', '1');
await page.click('#dlg-connect');
await page.waitForSelector('.retry-btn', { timeout: 15000 });
await shot('reconnect');

await app.close(); mock.kill();
console.log('done');
process.exit(0);

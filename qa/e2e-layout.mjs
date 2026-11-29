// QA for panel layout: SFTP panel on demand (and auto-close on devices without SFTP), and
// drag-resizing the session sidebar and the AI panel. Needs qa/test-servers.mjs (SSH 2222).
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = path.join(ROOT, 'qa', 'screenshots');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-layout-'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 180000).unref();

const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_NO_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
await page.setViewportSize({ width: 1600, height: 900 }).catch(() => {});
for (let i = 0; i < 50 && !fs.existsSync(path.join(PROFILE, 'control.json')); i++) await page.waitForTimeout(100);
const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await page.waitForTimeout(150); } return false; };
const cols = () => page.$eval('.pane.active .xterm-screen', e => Math.round(e.getBoundingClientRect().width)); // canvas width = cols × cell width
const width = sel => page.$eval(sel, e => e.getBoundingClientRect().width);
const drag = async (sel, dx) => { const b = await (await page.$(sel)).boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 8; i++) await page.mouse.move(x + dx * i / 8, y); await page.mouse.up(); await page.waitForTimeout(300); };

fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([
  { id: 'cisco', name: 'Cisco-like router', folder: 'Lab', kind: 'ssh', host: '127.0.0.1', port: 2222, username: 'nosftp' },
  { id: 'linux', name: 'Linux box', folder: 'Lab', kind: 'ssh', host: '127.0.0.1', port: 2222, username: 'qa' },
  { id: 'legacy', name: 'Old Cisco 2960', folder: 'Lab', kind: 'ssh', host: '127.0.0.1', port: 2224, username: 'qa' },
]));
await page.reload(); await page.waitForSelector('#tree .fold');
check('📁 Files disabled with no tab', await page.isDisabled('#btn-files'));
const open = async (name, pw = 'qa-pass') => {
  await page.fill('#filter', name); await page.waitForTimeout(200);
  if (!(await page.isVisible(`#tree .sess:has-text("${name}")`))) await page.click('#btn-expand');
  await page.dblclick(`#tree .sess:has-text("${name}")`);
  await page.waitForSelector('dialog[open] input.ask', { timeout: 5000 }); await page.fill('dialog[open] input.ask', pw); await page.keyboard.press('Enter');
};

// ---- Cisco-like device: no SFTP panel, no error ----
await open('Cisco-like router');
check('SSH to device connects', await waitTerm(/nosftp@testbox>|testbox>/));
await page.waitForTimeout(1200);
check('no SFTP panel on the left by default', !(await page.$('.pane.active .sftp')));
check('no SFTP error in the status bar', !/SFTP|Channel open failure/.test(await page.textContent('#status')), await page.textContent('#status'));
const termW = await width('.pane.active .term');
check('terminal uses the full width of the work area', Math.abs(termW - await width('#panes')) < 12, `${termW} vs ${await width('#panes')}`);
await page.screenshot({ path: path.join(OUT, '60-no-sftp-panel.png') });
await page.click('#btn-files');
await page.waitForTimeout(1500);
check('📁 Files on a device without SFTP: panel closes itself, clear message', !(await page.$('.pane.active .sftp')) && /no file access on this device/.test(await page.textContent('#status')), await page.textContent('#status'));

// ---- old Cisco that only offers legacy SSH algorithms (DH group1/14-sha1, ssh-rsa, aes-cbc) ----
await open('Old Cisco 2960');
check('legacy-algorithm device connects (was: no matching key exchange algorithm)', await waitTerm(/LEGACY-SW#/), (await termText()).slice(0, 120));
await page.click('.pane.active .term'); await page.keyboard.type('show version\r');
check('commands work over the legacy connection', await waitTerm(/C2960 legacy/));
await page.screenshot({ path: path.join(OUT, '63-legacy-cisco-ssh.png') });

// ---- Linux box: panel on demand ----
await open('Linux box');
check('Linux SSH connects', await waitTerm(/qa@testbox>/));
check('SFTP panel hidden by default here too', !(await page.$('.pane.active .sftp')));
await page.click('#btn-files');
await page.waitForSelector('.pane.active .sftp li:has-text("hello.txt")', { timeout: 8000 }).then(() => check('📁 Files opens the SFTP panel with remote files', true), () => check('📁 Files opens the SFTP panel with remote files', false));
check('button shows the panel is on', await page.$eval('#btn-files', b => b.classList.contains('on')));
await page.click('#btn-files'); await page.waitForTimeout(300);
check('📁 Files again hides it', await page.isHidden('.pane.active .sftp'));
await page.click('.tab:has-text("Cisco-like router")');
check('📁 Files state follows the active tab', !(await page.$eval('#btn-files', b => b.classList.contains('on'))));

// ---- drag the session sidebar ----
const sb0 = await width('#sidebar'); const c0 = await cols();
await drag('#splitter', -100);
const sb1 = await width('#sidebar'); const c1 = await cols();
check('drag sidebar handle left → sidebar narrower', sb1 < sb0 - 80, `${sb0} → ${sb1}`);
check('terminal refits wider (more columns)', c1 > c0 + 60, `screen ${c0} → ${c1}px`);

// ---- drag the AI panel ----
await page.click('#btn-claude'); await page.waitForTimeout(400);
check('AI panel has a resize handle', await page.isVisible('#splitter-ai'));
const ai0 = await width('#claude'); const s0 = await cols();
await drag('#splitter-ai', -300);
const ai1 = await width('#claude'); const s1 = await cols();
check('drag AI handle left → AI panel wider, terminal refits narrower', ai1 > ai0 + 250 && s1 < s0 - 200, `ai ${ai0}→${ai1}, screen ${s0}→${s1}`);
await page.screenshot({ path: path.join(OUT, '61-wide-ai-panel.png') });
await drag('#splitter-ai', 250);
const ai2 = await width('#claude'); const s2 = await cols();
check('drag AI handle right → AI panel narrower, terminal wider', ai2 < ai1 - 200 && s2 > s1 + 150, `ai ${ai1}→${ai2}, screen ${s1}→${s2}`);
await drag('#splitter-ai', 1000);
check('AI panel cannot shrink below 280px', Math.round(await width('#claude')) >= 280, `${await width('#claude')}`);
await page.reload(); await page.waitForSelector('body[data-ready]'); await page.click('#btn-claude'); await page.waitForTimeout(300);
check('AI panel width remembered after restart', Math.abs((await width('#claude')) - 280) < 4, `${await width('#claude')}`);
await page.dblclick('#splitter-ai'); await page.waitForTimeout(200);
check('double-click resets AI panel to 380px', Math.abs((await width('#claude')) - 380) < 2);
await page.click('#cl-close');
check('handle hidden when AI panel closed', await page.isHidden('#splitter-ai'));
await page.screenshot({ path: path.join(OUT, '62-layout-after.png') });

await app.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

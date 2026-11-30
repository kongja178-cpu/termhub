// Exploratory QA: edge cases across every UI feature (tab lifecycle, dialogs, tree, files, log, snippets,
// multi-exec, settings, local shell, telnet, import, AI panel). Needs qa/test-servers.mjs. Synthetic data only.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-explore-'));
const LOGDIR = path.join(PROFILE, 'logs'); fs.mkdirSync(LOGDIR);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + String(detail).slice(0, 220) : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 420000).unref();

fs.writeFileSync(path.join(PROFILE, 'settings.json'), JSON.stringify({ logDir: LOGDIR }));
const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_NO_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...LAUNCH, env });
const mainErrors = [];
app.process().stderr?.on('data', d => { const s = String(d); if (/Unhandled|Uncaught|TypeError|ReferenceError|ERR_/i.test(s)) mainErrors.push(s.trim().slice(0, 200)); });
const page = await app.firstWindow();
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(e.message));
page.on('console', m => { if (m.type() === 'error') pageErrors.push('console: ' + m.text()); });
await page.waitForSelector('body[data-ready]');

const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await page.waitForTimeout(150); } return false; };
const disabled = sel => page.$eval(sel, b => b.disabled);
const tabCount = () => page.$$eval('#tabs .tab', t => t.length);
const closeAllTabs = async () => { while (await page.$('#tabs .tab .x')) { await page.click('#tabs .tab .x'); await page.waitForTimeout(120); } };
const dialogOpen = sel => page.$eval(sel, d => d.open);
const scenario = async (name, fn) => { try { await fn(); } catch (e) { check(`${name}: scenario crashed`, false, e.message.split('\n')[0]); await page.keyboard.press('Escape').catch(() => {}); } };
async function fillSession(f) {
  await page.click('#btn-new');
  await page.selectOption('#form select[name=kind]', f.kind);
  for (const [k, v] of Object.entries(f)) if (k !== 'kind') await page.fill(`#form [name=${k}]`, String(v));
}
const sessionsOnDisk = () => { try { return JSON.parse(fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8')); } catch { return []; } };

// ---------- 1. session dialog ----------
await scenario('dialog', async () => {
  await fillSession({ kind: 'ssh', name: 'Enter Box', folder: 'QA', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass' });
  await page.press('#form [name=host]', 'Enter');
  await page.waitForTimeout(500);
  const saved = sessionsOnDisk().some(s => s.name === 'Enter Box');
  check('1a: Enter in the session dialog does not silently discard the new session', saved || await dialogOpen('#dlg'), `saved=${saved}`);
  if (await dialogOpen('#dlg')) await page.click('#dlg-save');
  await page.waitForTimeout(300);

  await fillSession({ kind: 'ssh', name: 'Edit Me', folder: 'QA', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass' });
  await page.click('#dlg-save'); await page.waitForTimeout(400);
  const before = sessionsOnDisk().filter(s => s.name === 'Edit Me');
  check('1b: Save creates exactly one session', before.length === 1);
  await page.fill('#filter', 'Edit Me'); await page.waitForTimeout(200);
  await page.hover('#tree .sess:has-text("Edit Me")'); await page.click('#tree .sess:has-text("Edit Me") button[title=Edit]');
  check('1c: Edit dialog prefilled', await page.inputValue('#form [name=host]') === '127.0.0.1' && await page.inputValue('#form [name=username]') === 'qa');
  await page.fill('#form [name=name]', 'Edited Box'); await page.click('#dlg-save'); await page.waitForTimeout(400);
  const after = sessionsOnDisk();
  check('1d: Edit renames in place (no duplicate, password kept)', !after.some(s => s.name === 'Edit Me') && after.filter(s => s.name === 'Edited Box').length === 1 && /^enc:/.test(after.find(s => s.name === 'Edited Box')?.password || ''));
  await page.fill('#filter', 'Edited Box'); await page.waitForTimeout(200);
  await page.hover('#tree .sess:has-text("Edited Box")'); await page.click('#tree .sess:has-text("Edited Box") button[title=Delete]');
  await page.click('dialog[open] button[value=ok]'); await page.waitForTimeout(400);
  check('1e: Delete removes the session', !sessionsOnDisk().some(s => s.name === 'Edited Box'));
  await page.fill('#filter', ''); await page.keyboard.press('Escape');
  // Esc after an earlier Save must not save the edit
  await page.fill('#filter', 'Enter Box'); await page.waitForTimeout(200);
  await page.hover('#tree .sess:has-text("Enter Box")'); await page.click('#tree .sess:has-text("Enter Box") button[title=Edit]');
  await page.fill('#form [name=name]', 'Should Not Save'); await page.keyboard.press('Escape'); await page.waitForTimeout(400);
  check('1j: Esc cancels an edit (nothing saved)', !sessionsOnDisk().some(s => s.name === 'Should Not Save'));
  // double-clicking the ✎ button must not also open a connection
  const tabsBefore = await tabCount();
  await page.hover('#tree .sess:has-text("Enter Box")'); await page.dblclick('#tree .sess:has-text("Enter Box") button[title=Edit]'); await page.waitForTimeout(600);
  check('1k: double-click on ✎ does not connect', (await tabCount()) === tabsBefore);
  if (await dialogOpen('#dlg')) await page.click('#form button[data-close=cancel]');
  await page.fill('#filter', ''); await page.keyboard.press('Escape');
  await fillSession({ kind: 'ssh', name: 'Live Box', folder: 'QA', host: '127.0.0.1', port: 2222, username: 'qa', password: 'qa-pass' });
  await page.click('#dlg-save'); await page.waitForTimeout(400);

  await page.click('#btn-new');
  await page.fill('#form [name=name]', ''); await page.click('#dlg-save'); await page.waitForTimeout(300);
  check('1f: empty name is rejected (dialog stays open)', await dialogOpen('#dlg'));
  await page.click('#form button[data-close=cancel]');
  await page.click('#btn-new'); await page.fill('#form [name=name]', 'No Host'); await page.selectOption('#form select[name=kind]', 'ssh');
  await page.click('#dlg-save'); await page.waitForTimeout(300);
  const nohost = sessionsOnDisk().find(s => s.name === 'No Host');
  check('1g: SSH session without host is rejected', !nohost, nohost ? 'saved with no host' : '');
  if (await dialogOpen('#dlg')) await page.click('#form button[data-close=cancel]');
  await page.click('#btn-new'); await page.fill('#form [name=name]', 'Bad Port'); await page.fill('#form [name=host]', '127.0.0.1'); await page.fill('#form [name=port]', '70000');
  await page.click('#dlg-save'); await page.waitForTimeout(300);
  check('1h: port 70000 is rejected', !sessionsOnDisk().some(s => s.name === 'Bad Port'));
  if (await dialogOpen('#dlg')) await page.click('#form button[data-close=cancel]');
  await page.click('#btn-new'); await page.fill('#form [name=name]', '<img src=x onerror=window.__xss=1>'); await page.fill('#form [name=host]', '127.0.0.1');
  await page.fill('#form [name=folder]', '<b>F</b>'); await page.click('#dlg-save'); await page.waitForTimeout(400);
  check('1i: HTML in name/folder is shown as text (no XSS)', !(await page.evaluate(() => window.__xss)) && !(await page.$('#tree b')));
});

// ---------- 2. tab lifecycle ----------
await scenario('tabs', async () => {
  await closeAllTabs();
  await page.fill('#filter', 'Live Box'); await page.waitForTimeout(300);
  await page.dblclick('#tree .sess:has-text("Live Box")');
  check('2a: SSH connects', await waitTerm(/qa@testbox>/));
  check('2b: Files enabled on live SSH tab', !(await disabled('#btn-files')));
  await page.click('.pane.active .term'); await page.keyboard.type('exit\r');
  await page.waitForTimeout(1500);
  check('2c: remote exit marks the tab dead', await page.$eval('#tabs .tab.active', t => t.classList.contains('dead')));
  check('2d: dead tab → Files disabled', await disabled('#btn-files'));
  check('2e: dead tab → Log disabled', await disabled('#btn-log'));
  await page.dblclick('#tree .sess:has-text("Live Box")');
  check('2f: reconnect same session in a new tab', await waitTerm(/qa@testbox>/) && (await tabCount()) === 2);
  // close a tab while it is still connecting (unroutable TEST-NET address)
  await page.click('#btn-new'); await page.fill('#form [name=name]', 'Slow Host'); await page.fill('#form [name=host]', '192.0.2.1'); await page.fill('#form [name=port]', '22');
  await page.fill('#form [name=username]', 'x'); await page.fill('#form [name=password]', 'x');
  await page.click('#dlg-connect'); await page.waitForTimeout(800);
  const n = await tabCount();
  await page.click('#tabs .tab.active .x'); await page.waitForTimeout(500);
  check('2g: closing a connecting tab removes it', (await tabCount()) === n - 1);
  await page.waitForTimeout(21000); // let the 20 s readyTimeout fire for the closed tab
  check('2h: late failure of a closed tab does not reopen or break anything', (await tabCount()) === n - 1 && !(await page.$('dialog[open]')));
  await closeAllTabs();
});

// ---------- 3. files panel ----------
await scenario('files', async () => {
  await page.dblclick('#tree .sess:has-text("Live Box")');
  await waitTerm(/qa@testbox>/);
  await page.click('#btn-files'); await page.waitForSelector('.pane.active .sftp li', { timeout: 8000 });
  check('3a: Files panel opens and lists', (await page.$$('.pane.active .sftp li')).length > 0);
  const dirName = 'qa dir ' + Date.now();
  await page.click('.pane.active .sftp button[title="New folder"]');
  await page.fill('dialog[open] input.ask', dirName); await page.keyboard.press('Enter'); await page.waitForTimeout(800);
  check('3b: mkdir with spaces appears', await page.$(`.pane.active .sftp li:has-text("${dirName}")`) !== null);
  await page.dblclick(`.pane.active .sftp li:has-text("${dirName}")`); await page.waitForTimeout(600);
  const cwd = await page.textContent('.pane.active .sftp .cwd').catch(() => '');
  check('3c: enter folder updates path', (cwd || '').includes(dirName), cwd);
  await page.dblclick('.pane.active .sftp li:has-text("..")'); await page.waitForTimeout(600);
  await page.click(`.pane.active .sftp li:has-text("${dirName}")`);
  await page.click('.pane.active .sftp button[title="Delete selected"]'); await page.click('dialog[open] button[value=ok]'); await page.waitForTimeout(800);
  check('3d: delete folder removes it', await page.$(`.pane.active .sftp li:has-text("${dirName}")`) === null);
  await page.click('#btn-files'); await page.waitForTimeout(200);
  check('3e: Files toggles the panel off', await page.$eval('.pane.active .sftp', p => p.hidden).catch(() => true));
  await closeAllTabs();
});

// ---------- 4. log toggle ----------
await scenario('log', async () => {
  await page.dblclick('#tree .sess:has-text("Live Box")'); await waitTerm(/qa@testbox>/);
  await page.click('#btn-log'); await page.waitForTimeout(400);
  check('4a: Log turns on', /Logging/.test(await page.textContent('#btn-log')));
  await page.click('.pane.active .term'); await page.keyboard.type('echo log-marker-123\r'); await page.waitForTimeout(800);
  await page.click('#tabs .tab.active .x'); await page.waitForTimeout(800);
  const files = fs.readdirSync(LOGDIR); const content = files.map(f => fs.readFileSync(path.join(LOGDIR, f), 'utf8')).join('\n');
  check('4b: log file written with session output', /log-marker-123/.test(content), files.join(','));
  check('4c: Log button resets after the tab closes', !/Logging/.test(await page.textContent('#btn-log')) && await disabled('#btn-log'));
});

// ---------- 5. snippets + multi-exec ----------
await scenario('snippets', async () => {
  await page.click('#btn-snip'); await page.waitForTimeout(200);
  const manage = await page.$('#snip-menu :text("Manage")') || await page.$('#snip-menu li:last-child');
  await manage.click(); await page.waitForTimeout(200);
  await page.fill('#snip-name', 'Echo two'); await page.fill('#snip-text', 'echo snip-one\necho snip-two');
  await page.click('#snip-add'); await page.waitForTimeout(300);
  check('5a: snippet saved', /Echo two/.test(await page.textContent('#snip-list')));
  await page.click('#snip-list button[data-a=edit]'); await page.waitForTimeout(200);
  check('5a2: ✎ loads the snippet and keeps the dialog open', await dialogOpen('#dlg-snip') && (await page.inputValue('#snip-name')) === 'Echo two');
  await page.click('#form-snip button[data-close=close]');
  await page.click('#btn-snip'); await page.waitForTimeout(200);
  await page.click('#snip-menu :text("Echo two")'); await page.waitForTimeout(500);
  check('5b: running a snippet with no tab open does not crash', pageErrors.length === 0, pageErrors.join(' | '));
  await page.dblclick('#tree .sess:has-text("Live Box")'); await waitTerm(/qa@testbox>/);
  await page.click('#btn-local'); await page.waitForTimeout(2500);
  await page.check('#multiexec');
  await page.click('#btn-snip'); await page.click('#snip-menu :text("Echo two")'); await page.waitForTimeout(2000);
  const local = await termText();
  await page.click('#tabs .tab:first-child'); await page.waitForTimeout(300);
  const ssh = await termText();
  check('5c: multi-exec snippet reaches both tabs (both lines)', /snip-two/.test(local) && /snip-two/.test(ssh), `local=${/snip-two/.test(local)} ssh=${/snip-two/.test(ssh)}`);
  await page.uncheck('#multiexec');
  await closeAllTabs();
});

// ---------- 6. local shell + telnet ----------
await scenario('local+telnet', async () => {
  await page.click('#btn-local'); await page.waitForTimeout(2500);
  await page.click('.pane.active .term'); await page.keyboard.type('exit\r'); await page.waitForTimeout(1500);
  check('6a: local shell exit marks tab dead', await page.$eval('#tabs .tab.active', t => t.classList.contains('dead')));
  await closeAllTabs();
  await fillSession({ kind: 'telnet', name: 'QA Telnet', folder: 'QA', host: '127.0.0.1', port: 2323 });
  await page.click('#dlg-connect');
  check('6b: telnet connects', await waitTerm(/./, 6000));
  await closeAllTabs();
});

// ---------- 7. settings ----------
await scenario('settings', async () => {
  await page.click('#btn-settings'); await page.uncheck('#set-highlight'); await page.click('#set-save'); await page.waitForTimeout(300);
  await page.click('#btn-settings');
  check('7a: settings persist (highlight off)', !(await page.isChecked('#set-highlight')));
  await page.check('#set-highlight'); await page.click('#set-save'); await page.waitForTimeout(200);
  await page.click('#btn-settings'); await page.press('#set-logdir', 'Escape'); await page.waitForTimeout(200);
  check('7b: Escape closes settings', !(await dialogOpen('#dlg-settings')));
});

// ---------- 8. tree ----------
await scenario('tree', async () => {
  await page.fill('#filter', 'zzz-nothing'); await page.waitForTimeout(200);
  check('8a: filter with no match shows message', /No sessions match/.test(await page.textContent('#tree')));
  await page.press('#filter', 'Escape'); await page.waitForTimeout(200);
  check('8b: Escape clears filter', (await page.inputValue('#filter')) === '' && (await page.$$('#tree .fold')).length > 0);
  await page.click('#btn-expand'); await page.waitForTimeout(200);
  check('8c: expand all opens folders', (await page.$$('#tree .fold.open')).length === (await page.$$('#tree .fold')).length);
  await page.click('#btn-collapse'); await page.waitForTimeout(200);
  check('8d: collapse all closes folders', (await page.$$('#tree .fold.open')).length === 0);
});

// ---------- 9. AI panel ----------
await scenario('ai', async () => {
  await page.click('#btn-claude'); await page.waitForTimeout(400);
  check('9a: AI panel opens', await page.isVisible('#claude'));
  await page.click('#cl-close'); await page.waitForTimeout(300);
  check('9b: AI panel closes', !(await page.isVisible('#claude')));
});

await scenario('creds+corrupt', async () => {
  await page.evaluate(() => window.api.saveCred({ name: 'QA Cred', username: 'qa' }));
  await page.click('#btn-settings'); await page.waitForTimeout(300);
  await page.click('#cred-list li:has-text("QA Cred") button[data-a=del]'); await page.waitForTimeout(300);
  check('10a: credential delete asks to confirm first', /QA Cred/.test(await page.textContent('#cred-list')));
  await page.click('#cred-list li:has-text("QA Cred") button[data-a=del]'); await page.waitForTimeout(400);
  check('10b: second click deletes it', !/QA Cred/.test(await page.textContent('#cred-list')));
  await page.click('#form-settings button[data-close=cancel]');
  const file = path.join(PROFILE, 'sessions.json');
  fs.writeFileSync(file, '{ broken');
  await page.click('#btn-new'); await page.fill('#form [name=name]', 'After Corrupt'); await page.fill('#form [name=host]', '127.0.0.1');
  await page.click('#dlg-save'); await page.waitForTimeout(600);
  check('10c: a damaged sessions.json is not overwritten', fs.readFileSync(file, 'utf8') === '{ broken', fs.readFileSync(file, 'utf8').slice(0, 40));
  check('10d: the user is told the session was not saved', /not saved/i.test(await page.textContent('#status')), await page.textContent('#status'));
  check('10e: a copy of the damaged file is kept', fs.readdirSync(PROFILE).some(f => f.startsWith('sessions.json.corrupt-')));
});

check('no renderer errors overall', pageErrors.length === 0, pageErrors.join(' | '));
check('no main-process errors overall', mainErrors.length === 0, mainErrors.join(' | '));
await app.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

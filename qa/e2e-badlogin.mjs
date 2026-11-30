// Regression QA: a failed login (wrong password / missing username) must never leave a session stuck.
// Needs qa/test-servers.mjs (SSH 2222: user "qa", password "qa-pass"). All data is synthetic.
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-badlogin-'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 240000).unref();

const base = { kind: 'ssh', host: '127.0.0.1', port: 2222, folder: 'QA' };
fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([
  { ...base, id: 'qa-nouser', name: 'NoUser Box' },                       // no username, no credential
  { ...base, id: 'qa-user', name: 'Cancel Box', username: 'qa' },         // username only
  { ...base, id: 'qa-cred', name: 'Cred Box', credentialId: 'cred-1' },   // shared credential
]));
fs.writeFileSync(path.join(PROFILE, 'credentials.json'), JSON.stringify([{ id: 'cred-1', name: 'QAcred', username: 'qa' }]));

const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_NO_AI: '1' }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
await page.waitForSelector('#tree .fold');

const read = f => fs.readFileSync(path.join(PROFILE, f), 'utf8');
const store = () => JSON.parse(read('sessions.json'));
const creds = () => JSON.parse(read('credentials.json'));
const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await page.waitForTimeout(150); } return false; };
const open = async name => { await page.fill('#filter', name); await page.waitForTimeout(250); await page.dblclick(`#tree .sess:has-text("${name}")`); };
const prompt = async (kind, ms = 8000) => { await page.waitForSelector(`dialog[open] input.ask${kind === 'password' ? '[type=password]' : ':not([type=password])'}`, { timeout: ms }); return page.textContent('dialog[open] p'); };
const answer = async v => { await page.fill('dialog[open] input.ask', v); await page.keyboard.press('Enter'); };
const noPrompt = async () => { await page.waitForTimeout(700); return !(await page.$('dialog[open] input.ask')); };

// ---- A: no username saved: asks username, wrong password, then retry prompt, then success ----
await open('NoUser Box');
check('A: asks for the missing username', /Username for 127\.0\.0\.1/.test(await prompt('text')));
await answer('qa');
await prompt('password'); await answer('wrong-pass');
const retryA = await prompt('password');
check('A: wrong password → "Login failed" re-prompt (not stuck)', /Login failed/.test(retryA), retryA.replace(/\s+/g, ' ').slice(0, 120));
check('A: nothing saved while the login is failing', !store().find(s => s.id === 'qa-nouser').password && !store().find(s => s.id === 'qa-nouser').username);
await answer('qa-pass');
check('A: connects after retry', await waitTerm(/qa@testbox>/));
await page.waitForTimeout(500);
const A = store().find(s => s.id === 'qa-nouser');
check('A: username + encrypted password saved only after success', A.username === 'qa' && /^enc:/.test(A.password || '') && !read('sessions.json').includes('qa-pass'));

// ---- B: wrong password then Cancel: nothing saved; next open asks again and works ----
await open('Cancel Box');
await prompt('password'); await answer('bad-1');
await prompt('password');                                   // retry prompt
await page.click('dialog[open] button[type=button]');       // Cancel
await page.waitForSelector('.pane.active .info');
check('B: cancel shows "Connection failed"', /Connection failed/.test(await page.textContent('.pane.active .info')));
check('B: bad password was NOT saved', !store().find(s => s.id === 'qa-user').password);
await open('Cancel Box');
check('B: reopening asks for the password again (not stuck)', /Password for qa@127\.0\.0\.1/.test(await prompt('password')));
await answer('qa-pass');
check('B: connects with the right password', await waitTerm(/qa@testbox>/));

// ---- C: a WRONG password already saved in a shared credential can be replaced ----
await page.evaluate(() => window.api.saveCred({ id: 'cred-1', name: 'QAcred', username: 'qa', password: 'WRONG-SAVED' }));
check('C: setup: credential has a saved (wrong) password', creds()[0].password?.startsWith('enc:'));
await open('Cred Box');
const retryC = await prompt('password');
check('C: saved wrong password → "Login failed" re-prompt', /Login failed/.test(retryC), retryC.replace(/\s+/g, ' ').slice(0, 120));
await answer('qa-pass');
check('C: connects after replacing the password', await waitTerm(/qa@testbox>/));
await page.waitForTimeout(500);
await open('Cred Box');
check('C: next open uses the fixed password without asking', await noPrompt());
check('C: …and connects', await waitTerm(/qa@testbox>/));

// ---- D: after a successful retry the session is remembered ----
await open('NoUser Box');
check('D: saved session no longer asks', await noPrompt());

// ---- E: after closing the last tab the toolbar resets (Files/Log/Break disabled) ----
check('E: Files enabled on a connected SSH tab', !(await page.$eval('#btn-files', b => b.disabled)));
while (await page.$('#tabs .tab .x')) { await page.click('#tabs .tab .x'); await page.waitForTimeout(150); }
const tb = await page.evaluate(() => ['#btn-files', '#btn-log', '#btn-break'].map(s => document.querySelector(s).disabled));
check('E: no tabs → Files, Log and Break are disabled', tb.every(Boolean), JSON.stringify(tb));
check('E: welcome screen shown again', await page.isVisible('#welcome'));

await app.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

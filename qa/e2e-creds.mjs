// QA for shared credentials and MobaXterm "[Name]" usernames. Needs qa/test-servers.mjs (SSH 2222).
import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = path.join(ROOT, 'qa', 'screenshots');
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-creds-'));
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 180000).unref();

// MobaXterm-style fixture: two sessions share [QAcred] (username in [Credentials]); one uses [NoUserCred] (unknown username)
const ini = path.join(PROFILE, 'MobaXterm.ini');
const ssh = (name, user) => `${name}=#109#0%127.0.0.1%2222%${user}%%-1%-1%%%%%0%-1%0%%%-1%-1%0%0#MobaFont%10#0# #-1`;
fs.writeFileSync(ini, ['[Credentials]', 'QAcred=qa:NOT-A-REAL-SECRET-ENCRYPTED-BLOB', '',
  '[Bookmarks]', 'SubRep=', 'ImgNum=42',
  ssh('Switch A', '[QAcred]'), ssh('Switch B', '[QAcred]'), ssh('Odd Box', '[NoUserCred]'), ssh('Plain Box', 'qa'), ''].join('\r\n'));

const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_MOBA_INI: ini }; delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
for (let i = 0; i < 50 && !fs.existsSync(path.join(PROFILE, 'control.json')); i++) await page.waitForTimeout(100);
const ctl = JSON.parse(fs.readFileSync(path.join(PROFILE, 'control.json'), 'utf8'));
const rpc = async (method, params = {}) => (await (await fetch(`http://127.0.0.1:${ctl.port}/rpc`, { method: 'POST', headers: { authorization: `Bearer ${ctl.token}` }, body: JSON.stringify({ method, params }) })).json()).result;
const termText = () => page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
const waitTerm = async (re, ms = 12000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await termText())) return true; await page.waitForTimeout(150); } return false; };
const open = async name => { await page.fill('#filter', name); await page.waitForTimeout(250); await page.dblclick(`#tree .sess:has-text("${name}")`); };

// ---- import ----
const imp = await rpc('import_mobaxterm', { file: ini });
check('fixture imported', imp.added === 4, JSON.stringify(imp));
const sessions = JSON.parse(fs.readFileSync(path.join(PROFILE, 'sessions.json'), 'utf8'));
const creds = JSON.parse(fs.readFileSync(path.join(PROFILE, 'credentials.json'), 'utf8'));
const A = sessions.find(s => s.name === 'Switch A'), B = sessions.find(s => s.name === 'Switch B'), O = sessions.find(s => s.name === 'Odd Box');
const qa = creds.find(c => c.name === 'QAcred'), nu = creds.find(c => c.name === 'NoUserCred');
check('no "[Name]" left as a username', !sessions.some(s => /^\[.*\]$/.test(s.username || '')));
check('[QAcred] → shared credential with username from MobaXterm', qa?.username === 'qa' && A.credentialId === qa.id && B.credentialId === qa.id, JSON.stringify({ user: qa?.username }));
check('MobaXterm password blob NOT imported', !JSON.stringify(creds).includes('NOT-A-REAL-SECRET') && !qa.password);
check('unknown credential created without username', !!nu && !nu.username && O.credentialId === nu.id);
check('plain usernames unchanged', sessions.find(s => s.name === 'Plain Box').username === 'qa');
await page.reload(); await page.waitForSelector('#tree .fold');

// ---- first connect asks once for the credential's password ----
await open('Switch A');
await page.waitForSelector('dialog[open] input.ask[type=password]', { timeout: 5000 });
const promptTxt = await page.textContent('dialog[open] p');
check('prompt names the real user and the shared credential', /Password for qa — credential "QAcred", used by 2 sessions/.test(promptTxt), promptTxt);
await page.screenshot({ path: path.join(OUT, '40-credential-prompt.png') });
await page.fill('dialog[open] input.ask', 'qa-pass'); await page.keyboard.press('Enter');
check('Switch A connects as qa', await waitTerm(/qa@testbox>/));
check('credential password stored encrypted', /"password": "enc:/.test(fs.readFileSync(path.join(PROFILE, 'credentials.json'), 'utf8')) && !fs.readFileSync(path.join(PROFILE, 'credentials.json'), 'utf8').includes('qa-pass'));

// ---- second session with the same credential: no prompt ----
await open('Switch B');
await page.waitForTimeout(600);
check('Switch B does not ask again', !(await page.$('dialog[open] input.ask')));
check('Switch B connects with the shared credential', await waitTerm(/qa@testbox>/));

// ---- AI/MCP path uses the credential too ----
const o = await rpc('open_session', { name: 'Switch A' });
check('AI open_session works with shared credential', /qa@testbox/.test(o?.banner || ''), String(JSON.stringify(o)).slice(0, 120));

// ---- unknown-username credential asks for username, then password ----
await open('Odd Box');
await page.waitForSelector('dialog[open] input.ask', { timeout: 5000 });
check('asks for username when MobaXterm had none', /Username for credential "NoUserCred"/.test(await page.textContent('dialog[open] p')));
await page.fill('dialog[open] input.ask', 'qa'); await page.keyboard.press('Enter');
await page.waitForSelector('dialog[open] input.ask[type=password]', { timeout: 5000 });
await page.fill('dialog[open] input.ask', 'qa-pass'); await page.keyboard.press('Enter');
check('Odd Box connects after filling the credential', await waitTerm(/qa@testbox>/));

// ---- settings lists credentials ----
await page.click('#btn-settings');
const credTxt = await page.textContent('#cred-list');
check('settings lists credentials with usage and status', /QAcred/.test(credTxt) && /2 session\(s\)/.test(credTxt) && /password saved/.test(credTxt), credTxt.replace(/\s+/g, ' ').slice(0, 160));
await page.screenshot({ path: path.join(OUT, '41-credentials-settings.png') });
await page.click('#form-settings button[data-close=cancel]');

await app.close();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

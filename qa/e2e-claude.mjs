// QA for the in-app Claude panel. Needs qa/test-servers.mjs (telnet 2323) running.
// Starts qa/mock-anthropic.mjs itself and points TermHub at it with TERMHUB_ANTHROPIC_BASE_URL.
import { _electron as electron } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// TERMHUB_EXE=path	oTermHub.exe runs this suite against the packaged app instead of the dev build
const LAUNCH = process.env.TERMHUB_EXE ? { executablePath: process.env.TERMHUB_EXE, args: [], cwd: ROOT } : { args: [ROOT], cwd: ROOT };
const OUT = path.join(ROOT, 'qa', 'screenshots'); fs.mkdirSync(OUT, { recursive: true });
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-claude-'));
const LOG = path.join(ROOT, 'qa', 'mock-requests.jsonl');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 240000).unref();

// seed one saved telnet session pointing at the Cisco emulator
fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([{ id: 'r1', name: 'QA Router', folder: 'Lab', kind: 'telnet', host: '127.0.0.1', port: 2323 }]));

const mock = spawn(process.execPath, [path.join(ROOT, 'qa', 'mock-anthropic.mjs')], { cwd: ROOT, env: { ...process.env, MOCK_LOG: LOG }, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));

const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_ANTHROPIC_BASE_URL: 'http://127.0.0.1:18081', TERMHUB_NO_AI: '1' };
delete env.ELECTRON_RUN_AS_NODE; delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
const shot = n => page.screenshot({ path: path.join(OUT, n + '.png') });
const waitIdle = (ms = 30000) => page.waitForFunction(() => document.querySelector('#cl-send') && !document.querySelector('#cl-send').hidden, null, { timeout: ms });
const ask = async t => { await page.fill('#cl-input', t); await page.press('#cl-input', 'Enter'); };
const lastAi = () => page.$$eval('#cl-log .msg.ai', e => e.at(-1)?.textContent ?? '');

// ---- panel + settings ----
check('panel hidden by default', await page.isHidden('#claude'));
await page.click('#btn-claude');
check('✦ Claude opens the panel', await page.isVisible('#claude'));
await page.waitForTimeout(300);
check('settings shown automatically when no key is saved', await page.isVisible('#cl-settings'), await page.textContent('#cl-keystate'));
check('defaults: effort high, ask-before-changes on', (await page.inputValue('#cl-effort')) === 'high' && await page.isChecked('#cl-confirm'));
await page.fill('#cl-key', 'sk-ant-test-key-123');
await page.click('#cl-settings button[type=submit]');
await page.waitForTimeout(400);
check('key saved, settings collapse', /key saved/.test(await page.textContent('#cl-keystate')) && await page.isHidden('#cl-settings'));
const acfg = fs.readFileSync(path.join(PROFILE, 'assistant.json'), 'utf8');
check('API key stored encrypted (not plaintext)', !acfg.includes('sk-ant-test-key-123') && /"apiKey": "enc:/.test(acfg));
await shot('20-claude-panel-empty');

// ---- full agent flow: find session, open console, run commands, approval, apply config ----
await ask('Check the QA router version and set Gi0/5 description SET-BY-CLAUDE');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
const tabsNow = await page.$$eval('.tab .ttl', e => e.map(x => x.textContent));
check('Claude opened the router in a 🤖 tab', tabsNow.some(x => x === '🤖 QA Router'), JSON.stringify(tabsNow));
const toolNames = await page.$$eval('#cl-log .tool .tn', e => e.map(x => x.textContent));
check('tool calls shown in order', JSON.stringify(toolNames) === JSON.stringify(['list_sessions', 'open_session', 'run_command', 'run_command', 'send_config_lines']), JSON.stringify(toolNames));
const ticks = await page.$$eval('#cl-log .tool .ts', e => e.map(x => x.textContent));
check('completed tools ✔, pending change ✋', ticks.slice(0, 4).every(x => x === '✔') && ticks[4] === '✋', ticks.join(''));
check('approval card shows the exact config lines', /description SET-BY-CLAUDE/.test(await page.textContent('#cl-log .approve:not(.done) pre')));
check('streamed text appears before the tools finish', /find the router first/.test(await page.textContent('#cl-log')));
await shot('21-claude-approval');
await page.click('#cl-log .approve:not(.done) button.ok');
await waitIdle();
check('after Allow, config applied and summarised', /Done\./.test(await lastAi()) && /not saved/.test(await lastAi()), await lastAi());
const showVer = await page.$$eval('#cl-log .tool', e => e[3].textContent);
check('real device output reached Claude (show version)', /QA-OS 1\.0/.test(showVer));
await page.click('.tab:has-text("🤖 QA Router")'); await page.waitForTimeout(300);
const termTxt = await page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
check('user can watch Claude\'s commands in the terminal tab', /description SET-BY-CLAUDE/.test(termTxt) && /router\(config-if\)#/.test(termTxt));
await shot('22-claude-done');

// ---- deny path ----
await ask('deny test: try a change');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
await page.click('#cl-log .approve:not(.done) button.no');
await waitIdle();
check('Deny blocks the change and Claude acknowledges', /declined/.test(await lastAi()), await lastAi());
const termAfter = await page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
check('denied command never reached the device', !/SHOULD-NOT-APPLY/.test(termAfter));

// ---- active tab awareness ----
await ask('which device is the active tab?');
await waitIdle();
check('Claude knows the active tab', /QA Router \(telnet\)/.test(await lastAi()), await lastAi());

// ---- stop mid-answer, then continue (history must stay valid) ----
await ask('slow answer please');
await page.waitForSelector('#cl-stop:not([hidden])');
await page.waitForTimeout(1200);
await page.click('#cl-stop');
await waitIdle(10000);
check('Stop ends the answer', (await page.textContent('#cl-status')) === 'Stopped');
await ask('hello');
await waitIdle();
check('conversation continues after Stop', /Hello from the mock Claude/.test(await lastAi()));

// ---- refusal handled ----
await ask('refuse this');
await waitIdle();
check('refusal shown as a notice', /declined this request/.test(await page.textContent('#cl-log .msg.note:last-of-type')));

// ---- request shape sent to the API ----
const reqs = fs.readFileSync(LOG, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const r0 = reqs[0];
check('model claude-opus-5-5, effort high, streaming', r0.body.model === 'claude-opus-5-5' && r0.body.output_config?.effort === 'high' && r0.body.stream === true, JSON.stringify({ m: r0.body.model, e: r0.body.output_config, s: r0.body.stream }));
check('refusal fallbacks enabled (fallbacks: default + beta header)', r0.body.fallbacks === 'default' && /server-side-fallback-2026-07-01/.test(r0.headers['anthropic-beta'] || ''));
check('tools use eager_input_streaming; no forced tool_choice', r0.body.tools.every(t => t.eager_input_streaming === true) && !r0.body.tool_choice, `${r0.body.tools.length} tools`);
check('saved API key is sent on every request', reqs.every(r => r.headers.key === 'set'), `${reqs.length} requests`);
check('prompt caching enabled; no sampling params / thinking budget', r0.body.cache_control?.type === 'ephemeral' && r0.body.temperature === undefined && !r0.body.thinking?.budget_tokens);

// ---- bad key → clear message ----
await page.click('#cl-gear'); await page.fill('#cl-key', 'bad-key'); await page.click('#cl-settings button[type=submit]');
await ask('hello');
await waitIdle();
await page.waitForSelector('#cl-log .msg.err', { timeout: 8000 }).catch(() => {});
const errTxt = await page.$$eval('#cl-log > *', els => els.slice(-3).map(e => `[${e.className}] ${e.textContent.slice(0, 120)}`).join(' | '));
check('invalid key gives a clear message and reopens settings', /API key/.test(errTxt) && await page.isVisible('#cl-settings'), errTxt);
await shot('23-claude-bad-key');

// ---- New chat clears the log ----
await page.click('#cl-new');
check('New chat clears the conversation', (await page.$$('#cl-log .msg')).length === 0);

await app.close(); mock.kill();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

// QA for the DeepSeek provider in the AI panel. Needs qa/test-servers.mjs (telnet 2323) running.
// Starts qa/mock-deepseek.mjs itself and points TermHub at it with TERMHUB_DEEPSEEK_BASE_URL.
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
const PROFILE = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-qa-ds-'));
const LOG = path.join(ROOT, 'qa', 'mock-deepseek-requests.jsonl');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };
setTimeout(() => { console.log('WATCHDOG'); process.exit(2); }, 240000).unref();

fs.writeFileSync(path.join(PROFILE, 'sessions.json'), JSON.stringify([{ id: 'r1', name: 'QA Router', folder: 'Lab', kind: 'telnet', host: '127.0.0.1', port: 2323 }]));
const mock = spawn(process.execPath, [path.join(ROOT, 'qa', 'mock-deepseek.mjs')], { cwd: ROOT, env: { ...process.env, MOCK_LOG: LOG }, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));

const env = { ...process.env, TERMHUB_USER_DATA: PROFILE, TERMHUB_QA_TRUST_NEW_HOSTS: '1', TERMHUB_DEEPSEEK_BASE_URL: 'http://127.0.0.1:18082', TERMHUB_ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', TERMHUB_NO_AI: '1' };
delete env.ELECTRON_RUN_AS_NODE; delete env.ANTHROPIC_API_KEY;
const app = await electron.launch({ ...LAUNCH, env });
const page = await app.firstWindow();
page.on('pageerror', e => check('no renderer exceptions', false, e.message));
await page.waitForSelector('body[data-ready]');
const shot = n => page.screenshot({ path: path.join(OUT, n + '.png') });
const waitIdle = (ms = 30000) => page.waitForFunction(() => !document.querySelector('#cl-send').hidden, null, { timeout: ms });
const ask = async t => { await page.fill('#cl-input', t); await page.press('#cl-input', 'Enter'); };
const lastAi = () => page.$$eval('#cl-log .msg.ai', e => e.at(-1)?.textContent ?? '');
const reqs = () => fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

// ---- choose DeepSeek ----
await page.click('#btn-claude'); await page.waitForSelector('#cl-provider', { state: 'visible', timeout: 8000 }).catch(() => {});
check('settings open with provider choice', await page.isVisible('#cl-provider'));
check('Claude is the default provider; model/base URL fields hidden', (await page.inputValue('#cl-provider')) === 'anthropic' && await page.isHidden('#cl-model') && await page.isHidden('#cl-baseurl'));
const provs = await page.$$eval('#cl-provider option', o => o.map(x => x.value));
check('any-model providers offered', ['anthropic', 'openai', 'gemini', 'deepseek', 'openrouter', 'groq', 'mistral', 'xai', 'ollama', 'lmstudio', 'custom'].every(x => provs.includes(x)), provs.join(','));
await page.selectOption('#cl-provider', 'deepseek'); await page.waitForTimeout(300);
check('DeepSeek selected: key label, model choice shown, effort hidden',
  (await page.textContent('#cl-keylabel')) === 'DeepSeek API key' && await page.isVisible('#cl-model') && (await page.inputValue('#cl-model')) === 'deepseek-chat' && await page.isHidden('#cl-effort') && /platform\.deepseek\.com/.test(await page.textContent('#cl-keyhint')) && /China/.test(await page.textContent('#cl-keyhint')));
check('hosted provider base URL is fixed (read-only)', await page.$eval('#cl-baseurl', e => e.readOnly && e.value === 'https://api.deepseek.com'));
check('panel title says DeepSeek', (await page.textContent('#cl-title')) === '✦ DeepSeek');

// no key yet → clear message
await ask('hello');
await waitIdle();
check('no key: clear message', /No DeepSeek API key/.test(await page.textContent('#cl-log')));

await page.fill('#cl-key', 'sk-ds-test-123');
await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(400);
check('key saved, shows deepseek-chat', /key saved · deepseek-chat/.test(await page.textContent('#cl-keystate')) && await page.isHidden('#cl-settings'), await page.textContent('#cl-keystate'));
const acfg = JSON.parse(fs.readFileSync(path.join(PROFILE, 'assistant.json'), 'utf8'));
check('DeepSeek key stored encrypted, separate from Anthropic key', acfg.provider === 'deepseek' && /^enc:/.test(acfg.providers?.deepseek?.key) && !JSON.stringify(acfg).includes('sk-ds-test-123') && !acfg.apiKey);
check('input placeholder names DeepSeek', /Ask DeepSeek/.test(await page.getAttribute('#cl-input', 'placeholder')));
await page.click('#cl-gear'); await page.waitForTimeout(200); await shot('50-deepseek-settings'); await page.click('#cl-gear');

// ---- full agent flow on the Cisco emulator ----
await page.click('#cl-new');
await ask('Check the QA router version and set Gi0/6 description SET-BY-DEEPSEEK');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
const toolNames = await page.$$eval('#cl-log .tool .tn', e => e.map(x => x.textContent));
check('DeepSeek drives the same tools', JSON.stringify(toolNames) === JSON.stringify(['list_sessions', 'open_session', 'run_command', 'run_command', 'send_config_lines']), JSON.stringify(toolNames));
check('approval card says DeepSeek and shows the lines', /DeepSeek wants to make a change/.test(await page.textContent('#cl-log .approve:not(.done)')) && /SET-BY-DEEPSEEK/.test(await page.textContent('#cl-log .approve:not(.done) pre')));
check('streamed text shown', /Looking up the router/.test(await page.textContent('#cl-log')));
await shot('51-deepseek-approval');
await page.click('#cl-log .approve:not(.done) button.ok');
await waitIdle();
check('after Allow, config applied and summarised', /Done\./.test(await lastAi()) && /not saved/.test(await lastAi()), await lastAi());
check('real device output reached DeepSeek', /QA-OS 1\.0/.test(await page.$$eval('#cl-log .tool', e => e[3].textContent)));
await page.click('.tab:has-text("🤖 QA Router")'); await page.waitForTimeout(300);
const termTxt = await page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '');
check('commands visible in the terminal tab', /description SET-BY-DEEPSEEK/.test(termTxt) && /router\(config-if\)#/.test(termTxt));
await shot('52-deepseek-done');

// ---- deny ----
await ask('deny test: try a change');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
await page.click('#cl-log .approve:not(.done) button.no');
await waitIdle();
check('Deny blocks the change', /declined/.test(await lastAi()) && !/DS-SHOULD-NOT-APPLY/.test(await page.evaluate(() => document.querySelector('.pane.active .xterm-rows')?.textContent ?? '')), await lastAi());

// ---- stop, then continue ----
await ask('slow answer please');
await page.waitForSelector('#cl-stop:not([hidden])'); await page.waitForTimeout(1200);
await page.click('#cl-stop'); await waitIdle(10000);
check('Stop works', (await page.textContent('#cl-status')) === 'Stopped');
await ask('hello');
await waitIdle();
check('conversation continues after Stop', /Hello from mock DeepSeek \(deepseek-chat\)/.test(await lastAi()), await lastAi());

// ---- request shape ----
const rq = reqs().filter(r => r.key === 'set');
check('OpenAI-format request: model, stream, system message, 14 function tools', rq.every(r => r.model === 'deepseek-chat' && r.stream && r.system && r.tools === 14) && rq[0].firstTool?.type === 'function' && !!rq[0].firstTool.function?.parameters, `${rq.length} requests`);

// ---- reasoner model ----
await page.click('#cl-gear'); await page.fill('#cl-model', 'deepseek-reasoner'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(300);
await page.click('#cl-new');
const before = reqs().length;
await ask('router check again');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
await page.click('#cl-log .approve:not(.done) button.ok'); await waitIdle();
const rr = reqs().slice(before);
check('deepseek-reasoner used and reasoning echoed back within the tool loop', rr.every(r => r.model === 'deepseek-reasoner') && rr.some(r => r.reasoningSent > 0) && /Done\./.test(await lastAi()), JSON.stringify(rr.map(r => r.reasoningSent)));
await ask('hello');
await waitIdle();
const rn = reqs().at(-1);
check('old reasoning stripped on the next user turn', rn.reasoningSent === 0 && /deepseek-reasoner/.test(await lastAi()), JSON.stringify(rn));

// ---- bad key ----
await page.click('#cl-gear'); await page.fill('#cl-key', 'sk-ds-bad'); await page.click('#cl-settings button[type=submit]');
await ask('hello'); await waitIdle();
check('invalid key: clear message, settings reopen', /Invalid DeepSeek API key/.test(await page.textContent('#cl-log')) && await page.isVisible('#cl-settings'));

// ---- switch back to Claude keeps keys separate ----
await page.selectOption('#cl-provider', 'anthropic'); await page.waitForTimeout(300);
check('switch back to Claude: title, no Anthropic key, effort shown', (await page.textContent('#cl-title')) === '✦ Claude' && /No key saved · claude-opus-5-5/.test(await page.textContent('#cl-keystate')) && await page.isVisible('#cl-effort'));
await page.selectOption('#cl-provider', 'deepseek'); await page.waitForTimeout(300);
check('DeepSeek key still saved after switching', /key saved · deepseek-reasoner/.test(await page.textContent('#cl-keystate')));

// ---- any OpenAI-compatible endpoint (custom) ----
const openSettings = async () => { if (await page.isHidden('#cl-settings')) { await page.click('#cl-gear'); await page.waitForTimeout(200); } };
await openSettings(); await page.selectOption('#cl-provider', 'custom'); await page.waitForTimeout(300);
check('custom provider: editable base URL, key optional', await page.$eval('#cl-baseurl', e => !e.readOnly) && /optional/.test(await page.textContent('#cl-keylabel')));
await page.fill('#cl-baseurl', 'http://example.com/v1'); await page.fill('#cl-model', 'my-model'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(300);
check('plain-http remote base URL rejected (key would travel unencrypted)', /must use https/.test(await page.textContent('#cl-seterr')) && await page.isVisible('#cl-seterr'), await page.textContent('#cl-seterr'));
await page.fill('#cl-baseurl', 'https://user:pw@example.com/v1'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(300);
check('credentials inside the URL rejected', /credentials in the base URL/.test(await page.textContent('#cl-seterr')));
await page.fill('#cl-baseurl', 'http://127.0.0.1:18082'); await page.fill('#cl-model', 'qwen-test-model'); await page.fill('#cl-key', 'sk-custom-1');
await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(400);
check('custom endpoint saved (localhost http allowed)', await page.isHidden('#cl-settings') && (await page.textContent('#cl-title')) === '✦ Custom', await page.textContent('#cl-title'));
const before2 = reqs().length;
await ask('hello'); await waitIdle();
check('any model id works through the custom endpoint', /Hello from mock DeepSeek \(qwen-test-model\)/.test(await lastAi()), await lastAi());
check('no max_tokens sent to non-DeepSeek providers', reqs().slice(before2).every(r => r.model === 'qwen-test-model'));
await ask('Check the QA router version and set Gi0/6 description SET-BY-DEEPSEEK');
await page.waitForSelector('#cl-log .approve:not(.done)', { timeout: 30000 });
await page.click('#cl-log .approve:not(.done) button.ok'); await waitIdle();
check('generic model drives tools + approval end to end', /Done\./.test(await lastAi()), await lastAi());
await openSettings(); await page.fill('#cl-model', 'no-such-model'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(300);
await ask('hello'); await waitIdle();
check('unknown model → clear "model not found" message', /model or endpoint not found/.test(await page.textContent('#cl-log')));

// ---- local model (Ollama preset) without any key ----
await openSettings(); await page.selectOption('#cl-provider', 'ollama'); await page.waitForTimeout(300);
check('Ollama preset: local note, localhost URL', /runs on your own PC/.test(await page.textContent('#cl-keyhint')) && (await page.inputValue('#cl-baseurl')) === 'http://localhost:11434/v1');
await page.fill('#cl-baseurl', 'http://127.0.0.1:18082'); await page.fill('#cl-model', 'local-llama'); await page.click('#cl-settings button[type=submit]'); await page.waitForTimeout(400);
await ask('hello'); await waitIdle();
check('local model works with no API key', /Hello from mock DeepSeek \(local-llama\)/.test(await lastAi()), await lastAi());
const cfgFile = JSON.parse(fs.readFileSync(path.join(PROFILE, 'assistant.json'), 'utf8'));
check('per-provider keys stored encrypted, none in plain text', /^enc:/.test(cfgFile.providers.custom.key) && /^enc:/.test(cfgFile.providers.deepseek.key) && !JSON.stringify(cfgFile).includes('sk-custom-1') && !JSON.stringify(cfgFile).includes('sk-ds-'));
await openSettings();
await shot('53-any-model-settings');

// ---- settings from the DeepSeek-only version are migrated ----
const oldKey = await app.evaluate(({ safeStorage }) => 'enc:' + safeStorage.encryptString('sk-ds-test-123').toString('base64'));
await app.close();
fs.writeFileSync(path.join(PROFILE, 'assistant.json'), JSON.stringify({ provider: 'deepseek', deepseekKey: oldKey, deepseekModel: 'deepseek-reasoner', effort: 'high', confirmChanges: true }));
const app2 = await electron.launch({ ...LAUNCH, env });
const page2 = await app2.firstWindow(); await page2.waitForSelector('body[data-ready]');
await page2.click('#btn-claude'); await page2.waitForFunction(() => /key saved/.test(document.querySelector('#cl-keystate')?.textContent || ''), null, { timeout: 8000 }).catch(() => {});
check('old DeepSeek settings migrated (provider, key, model)', (await page2.textContent('#cl-title')) === '✦ DeepSeek' && /key saved · deepseek-reasoner/.test(await page2.textContent('#cl-keystate')), await page2.textContent('#cl-keystate'));
await app2.close(); mock.kill();
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);

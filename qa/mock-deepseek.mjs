// QA stand-in for DeepSeek's OpenAI-compatible POST /chat/completions (streaming SSE with tool_calls).
// Validates the conversation like the real API: every assistant tool_call answered by a role:"tool" message.
import http from 'node:http';
import fs from 'node:fs';

const PORT = Number(process.env.MOCK_PORT || 18082);
const LOG = process.env.MOCK_LOG || 'qa/mock-deepseek-requests.jsonl';
fs.writeFileSync(LOG, '');
let seq = 0;
const DEVICE = process.env.MOCK_DEVICE || 'QA Router';
const DESC = process.env.MOCK_DESC || 'SET-BY-DEEPSEEK';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const err = (res, status, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } })); };

async function reply(res, model, { text = '', reasoning = '', calls = [] }, slowMs = 0) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const id = `chatcmpl-${++seq}`;
  const chunk = (delta, finish = null) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  chunk({ role: 'assistant', content: '' });
  for (const part of reasoning.match(/.{1,10}/gs) || []) chunk({ reasoning_content: part });
  for (const part of text.match(/.{1,12}/gs) || []) { chunk({ content: part }); if (slowMs) await sleep(slowMs); }
  calls.forEach((c, i) => {
    const args = JSON.stringify(c.input);
    chunk({ tool_calls: [{ index: i, id: `call_${++seq}`, type: 'function', function: { name: c.name, arguments: '' } }] });
    for (let k = 0; k < args.length; k += 9) chunk({ tool_calls: [{ index: i, function: { arguments: args.slice(k, k + 9) } }] });
  });
  chunk({}, calls.length ? 'tool_calls' : 'stop');
  res.write('data: [DONE]\n\n'); res.end();
}
const call = (name, input) => ({ name, input });

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', async () => {
    if (req.method !== 'POST' || req.url !== '/chat/completions') return err(res, 404, req.url);
    const b = JSON.parse(body);
    const key = (req.headers.authorization || '').replace(/^Bearer /, '');
    fs.appendFileSync(LOG, JSON.stringify({ key: key === 'sk-ds-bad' ? 'bad' : key ? 'set' : null, model: b.model, stream: b.stream, tools: b.tools?.length, firstTool: b.tools?.[0],
      system: b.messages[0]?.role === 'system', reasoningSent: b.messages.filter(m => m.reasoning_content !== undefined).length, messages: b.messages.length }) + '\n');
    // local models (Ollama/LM Studio style) need no key; hosted ones do
    if ((!key && !String(b.model).startsWith('local-')) || key === 'undefined' || key === 'sk-ds-bad') return err(res, 401, 'Authentication Fails (no such user)');
    if (b.model === 'no-such-model') return err(res, 404, `The model ${b.model} does not exist`);
    if (b.max_tokens !== undefined && !String(b.model).startsWith('deepseek')) return err(res, 400, 'Unsupported parameter: max_tokens');

    const msgs = b.messages;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]; if (m.role !== 'assistant' || !m.tool_calls) continue;
      const answered = new Set(); for (let j = i + 1; j < msgs.length && msgs[j].role === 'tool'; j++) answered.add(msgs[j].tool_call_id);
      for (const tc of m.tool_calls) if (!answered.has(tc.id)) return err(res, 400, `tool_call ${tc.id} has no tool message`);
    }
    let start = 0; msgs.forEach((m, i) => { if (m.role === 'user') start = i; });
    const ask = msgs[start].content.toLowerCase();
    const tools = msgs.slice(start + 1).filter(m => m.role === 'tool');
    const step = tools.length, last = tools[step - 1];
    const lastJson = () => { try { return JSON.parse(last.content); } catch { return {}; } };
    const connFrom = () => { for (let k = tools.length - 1; k >= 0; k--) { try { const j = JSON.parse(tools[k].content); if (j.connId) return j.connId; } catch { /* not json */ } } return null; };
    const reasoning = b.model === 'deepseek-reasoner' ? 'The user wants the router checked. ' : '';

    if (ask.includes('router')) {
      const flow = [
        () => ({ reasoning, text: 'Looking up the router.', calls: [call('list_sessions', { query: DEVICE })] }),
        () => ({ reasoning, calls: [call('open_session', { name: lastJson().sessions?.[0]?.name ?? DEVICE })] }),
        () => ({ calls: [call('run_command', { connId: connFrom(), command: 'enable' })] }),
        () => ({ calls: [call('run_command', { connId: connFrom(), command: 'show version' })] }),
        () => ({ text: 'Version is QA-OS 1.0. Applying the description.', calls: [call('send_config_lines', { connId: connFrom(), lines: ['interface GigabitEthernet0/6', `description ${DESC}`, 'no shutdown'] })] }),
      ];
      if (step < flow.length) return reply(res, b.model, flow[step]());
      const ok = !last.content.startsWith('ERROR') && lastJson().ok === true;
      return reply(res, b.model, { text: ok ? `**Done.** Gi0/6 description \`${DESC}\`, no shutdown. Config **not saved**.` : `Not applied: ${last.content}` });
    }
    if (ask.includes('deny test')) {
      if (step === 0) return reply(res, b.model, { calls: [call('list_connections', {})] });
      if (step === 1) { const c = JSON.parse(last.content).find(x => x.open && x.kind === 'telnet'); return reply(res, b.model, { calls: [call('send_config_lines', { connId: c.connId, lines: ['hostname DS-SHOULD-NOT-APPLY'] })] }); }
      return reply(res, b.model, { text: last.content.includes('declined') ? 'Understood, you declined it, so I made no change.' : 'Applied.' });
    }
    if (ask.includes('slow')) return reply(res, b.model, { text: 'A deliberately slow DeepSeek answer that the user will stop before it finishes...' }, 400);
    return reply(res, b.model, { reasoning, text: `Hello from mock DeepSeek (${b.model}).` });
  });
}).listen(PORT, '127.0.0.1', () => console.log('mock deepseek on', PORT));

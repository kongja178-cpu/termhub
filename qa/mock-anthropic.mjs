// QA stand-in for POST /v1/messages (streaming SSE). Scripted scenarios keyed by the user's text.
// Validates the conversation shape like the real API (every tool_use answered by a tool_result).
import http from 'node:http';
import fs from 'node:fs';

const PORT = Number(process.env.MOCK_PORT || 18081);
const LOG = process.env.MOCK_LOG || 'qa/mock-requests.jsonl';
// Optional overrides so the README screenshot script can reuse the 'router' scenario with demo names.
const DEVICE = process.env.MOCK_DEVICE || 'QA Router', IFACE = process.env.MOCK_IFACE || 'GigabitEthernet0/5', DESC = process.env.MOCK_DESC || 'SET-BY-CLAUDE';
fs.writeFileSync(LOG, '');
let seq = 0;

const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function reply(res, blocks, stopReason, slowMs = 0) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  sse(res, 'message_start', { message: { id: `msg_mock_${++seq}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } } });
  for (const [i, b] of blocks.entries()) {
    if (b.type === 'text') {
      sse(res, 'content_block_start', { index: i, content_block: { type: 'text', text: '' } });
      for (const part of b.text.match(/.{1,12}/gs)) { sse(res, 'content_block_delta', { index: i, delta: { type: 'text_delta', text: part } }); if (slowMs) await sleep(slowMs); }
    } else {
      sse(res, 'content_block_start', { index: i, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = JSON.stringify(b.input);
      for (let k = 0; k < json.length; k += 15) sse(res, 'content_block_delta', { index: i, delta: { type: 'input_json_delta', partial_json: json.slice(k, k + 15) } });
    }
    sse(res, 'content_block_stop', { index: i });
  }
  sse(res, 'message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 42 } });
  sse(res, 'message_stop', {});
  res.end();
}
const err = (res, status, type, message) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ type: 'error', error: { type, message } })); };

const tool = (name, input) => ({ type: 'tool_use', id: `toolu_${++seq}`, name, input });
const text = t => ({ type: 'text', text: t });

http.createServer((req, res) => {
  let body = '';
  req.on('data', c => (body += c));
  req.on('end', async () => {
    if (req.method !== 'POST' || !req.url.startsWith('/v1/messages')) return err(res, 404, 'not_found_error', req.url);
    const b = JSON.parse(body);
    // current SDKs send the key as Authorization: Bearer; older ones as x-api-key
    const key = req.headers['x-api-key'] || (req.headers.authorization || '').replace(/^Bearer /, '') || null;
    fs.appendFileSync(LOG, JSON.stringify({ headers: { 'anthropic-beta': req.headers['anthropic-beta'], key: key ? (key === 'bad-key' ? 'bad' : 'set') : null }, body: { ...b, messages: b.messages.length } }) + '\n');
    if (!key) return err(res, 401, 'authentication_error', 'missing API key');
    if (key === 'bad-key') return err(res, 401, 'authentication_error', 'invalid API key');

    // Validate history: each assistant tool_use must be answered in the next user message.
    const msgs = b.messages;
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i]; if (m.role !== 'assistant' || typeof m.content === 'string') continue;
      const ids = m.content.filter(c => c.type === 'tool_use').map(c => c.id);
      if (!ids.length) continue;
      const next = msgs[i + 1]; const got = new Set((next && Array.isArray(next.content) ? next.content : []).filter(c => c.type === 'tool_result').map(c => c.tool_use_id));
      for (const id of ids) if (!got.has(id)) return err(res, 400, 'invalid_request_error', `tool_use ${id} has no tool_result`);
    }

    // The current exchange = messages after the last plain-text user message.
    let start = 0; msgs.forEach((m, i) => { if (m.role === 'user' && typeof m.content === 'string') start = i; });
    const ask = msgs[start].content.toLowerCase();
    const results = msgs.slice(start + 1).filter(m => m.role === 'user').flatMap(m => m.content).filter(c => c.type === 'tool_result');
    const step = results.length;
    const last = results[step - 1];
    const lastJson = () => { try { return JSON.parse(last.content); } catch { return {}; } };
    const connFrom = () => { for (let k = results.length - 1; k >= 0; k--) { try { const j = JSON.parse(results[k].content); if (j.connId) return j.connId; } catch { /* not json */ } } return null; };

    if (ask.includes('router')) {
      const flow = [
        () => [text("I'll find the router first."), tool('list_sessions', { query: DEVICE })],
        () => [tool('open_session', { name: lastJson().sessions?.[0]?.name ?? DEVICE })],
        () => [tool('run_command', { connId: connFrom(), command: 'enable' })],
        () => [tool('run_command', { connId: connFrom(), command: 'show version' })],
        () => [text('The router runs QA-OS 1.0. Applying the description now.'), tool('send_config_lines', { connId: connFrom(), lines: [`interface ${IFACE}`, `description ${DESC}`, 'no shutdown'] })],
      ];
      if (step < flow.length) return reply(res, flow[step](), 'tool_use');
      const ok = !last.is_error && lastJson().ok === true;
      return reply(res, [text(ok ? `**Done.** ${IFACE} now has description \`${DESC}\` and is no shutdown. Config was **not saved**.` : `The change was not applied: ${last.content}`)], 'end_turn');
    }
    if (ask.includes('deny test')) {
      if (step === 0) return reply(res, [tool('list_connections', {})], 'tool_use');
      if (step === 1) { const c = JSON.parse(last.content).find(x => x.open && x.kind === 'telnet'); return reply(res, [tool('send_config_lines', { connId: c.connId, lines: ['hostname SHOULD-NOT-APPLY'] })], 'tool_use'); }
      return reply(res, [text(last.is_error ? 'Understood, you declined it, so I made no change.' : 'Applied.')], 'end_turn');
    }
    if (ask.includes('active tab')) {
      if (step === 0) return reply(res, [tool('get_active_tab', {})], 'tool_use');
      return reply(res, [text(`You are looking at ${lastJson().name ?? 'no tab'} (${lastJson().kind ?? '-'}).`)], 'end_turn');
    }
    if (ask.includes('slow')) return reply(res, [text('This is a deliberately slow answer that the user will stop before it finishes streaming completely...')], 'end_turn', 400);
    if (ask.includes('refuse')) return reply(res, [], 'refusal');
    return reply(res, [text('Hello from the mock Claude.')], 'end_turn');
  });
}).listen(PORT, '127.0.0.1', () => console.log('mock anthropic on', PORT));

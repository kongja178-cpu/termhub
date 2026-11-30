// Local control API so an AI agent (via the bundled MCP server) can drive TermHub.
// Listens on 127.0.0.1 only, requires a random bearer token written to <userData>/control.json.
import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { SFTPWrapper, Client } from 'ssh2';
import type { Session, OpenResult } from './shared';

interface Deps {
  conns: Map<string, { write(d: string): void; close(): void; ssh?: Client; sftp?: () => Promise<SFTPWrapper>; sendBreak?: (ms?: number) => Promise<void> }>;
  serialList(): Promise<any[]>;
  importMoba(file?: string): any;
  metas: Map<string, { name: string; kind: string; sessionId: string; log: string; base: number; closed?: string; opened: number }>;
  openConn(s: Session): Promise<OpenResult>;
  sessionsPublic(): any[];
  notifyUi(ch: string, ...a: unknown[]): void;
  sftpOf(id: string): Promise<SFTPWrapper>;
}

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78DEHMc]/g;
export const clean = (s: string) => s.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const cb = <T>(fn: (cb: (e: any, r?: T) => void) => void) => new Promise<T>((res, rej) => fn((e, r) => (e ? rej(e) : res(r as T))));
const MAX_OUT = 100_000;
const cap = (s: string) => (s.length > MAX_OUT ? `…[${s.length - MAX_OUT} chars truncated]…\n` + s.slice(-MAX_OUT) : s);

export type Methods = Record<string, (p: any) => Promise<any>>;

// Tool implementations shared by the MCP control API and the in-app Claude panel.
export function createMethods(d: Deps): Methods {
  const need =(id: string) => { const c = d.conns.get(id); if (!c) throw new Error(`No open connection ${id} (it may have closed)`); return c; };
  const meta = (id: string) => { const m = d.metas.get(id); if (!m) throw new Error(`Unknown connection ${id}`); return m; };

  // Wait until output stops changing for `idleMs`, or until a regex matches the last line, bounded by timeoutMs.
  // With autoPage, pager prompts (Cisco " --More-- ", Linux "(END)"/"--More--") are answered with a space.
  async function waitOutput(id: string, from: number, { idleMs = 700, timeoutMs = 15000, until, autoPage = false }: { idleMs?: number; timeoutMs?: number; until?: string; autoPage?: boolean }) {
    const m = meta(id); const re = until ? new RegExp(until, 'm') : null;
    const t0 = Date.now(); let lastLen = -1; let lastChange = Date.now(); let paged = 0; let pagedAt = -1;
    for (;;) {
      const total = m.base + m.log.length;
      if (total !== lastLen) { lastLen = total; lastChange = Date.now(); }
      const text = clean(m.log.slice(Math.max(0, from - m.base)));
      const tail = text.slice(-200);
      if (autoPage && total !== pagedAt && /-+\s?More\s?-+\s*$/i.test(tail) && paged < 2000) { d.conns.get(id)?.write(' '); pagedAt = total; paged++; await sleep(150); continue; }
      if (re && re.test(tail)) break;
      if (total > from && Date.now() - lastChange >= (re ? Math.max(idleMs, 4000) : idleMs)) break; // prompt regex didn't match: fall back to idle
      if (m.closed || Date.now() - t0 >= timeoutMs) break;
      await sleep(100);
    }
    const end = m.base + m.log.length;
    const output = clean(m.log.slice(Math.max(0, from - m.base))).replace(/ ?-+\s?More\s?-+ ?(\x08+ *\x08*)?/gi, '').replace(/[\x08]+ +[\x08]+/g, '');
    const lastLine = output.split('\n').pop()!.trim();
    return { output: cap(output), prompt: lastLine, cursor: end, closed: m.closed ?? null, timedOut: Date.now() - t0 >= timeoutMs };
  }
  // Network-device prompt: "Switch>", "R1#", "R1(config-if)#", "[confirm]", "[yes/no]:", "Password:", "Username:", "rommon 1 >", "switch:"
  const DEVICE_PROMPT = String.raw`(^|\n)[^\n]*([>#$%]|\[confirm\]|\[yes/no\]:?|\(y/n\)\??|\[y/n\]:?|[Pp]assword:|[Uu]sername:|[Ll]ogin:|rommon \d+ >|^switch:)\s*$`;

  const methods: Methods = {
    async list_sessions() { return d.sessionsPublic(); },

    async list_connections() {
      return [...d.metas].map(([id, m]) => ({ connId: id, name: m.name, kind: m.kind, sessionId: m.sessionId, open: d.conns.has(id), closedReason: m.closed ?? null, cursor: m.base + m.log.length, sftp: !!d.conns.get(id)?.sftp }));
    },

    async open_session(p: { sessionId?: string; name?: string; session?: Session }) {
      let s: Session | undefined = p.session;
      if (!s) {
        const all = d.sessionsPublic();
        s = all.find(x => x.id === p.sessionId) ?? all.find(x => p.name && x.name.toLowerCase() === p.name.toLowerCase());
        if (!s) throw new Error(`Session not found. Known: ${all.map(x => x.name).join(', ') || '(none)'}`);
      }
      const r = await d.openConn(s);
      d.notifyUi('ai:opened', s, r);                     // the user sees the tab the AI opened
      if (s.kind === 'serial') d.conns.get(r.connId)?.write('\r'); // wake the console so the device prints its prompt
      const banner = ['ssh', 'local', 'telnet', 'serial'].includes(s.kind) ? await waitOutput(r.connId, 0, { idleMs: 1000, timeoutMs: 6000, until: s.kind === 'serial' || s.kind === 'telnet' ? DEVICE_PROMPT : undefined }) : null;
      return { connId: r.connId, kind: s.kind, sftp: r.sftp, info: r.info ?? null, banner: banner?.output ?? null, prompt: banner?.prompt ?? null, cursor: banner?.cursor ?? 0 };
    },

    async list_serial_ports() { return d.serialList(); },

    async send_break(p: { connId: string; ms?: number }) {
      const c = need(p.connId); if (!c.sendBreak) throw new Error('BREAK is only available on serial connections');
      const m = meta(p.connId); const from = m.base + m.log.length;
      await c.sendBreak(p.ms ?? 600);
      d.notifyUi('ai:activity', p.connId, 'AI sent BREAK');
      return await waitOutput(p.connId, from, { idleMs: 1500, timeoutMs: 8000 });
    },

    async import_mobaxterm(p: { file?: string }) { return d.importMoba(p.file); },

    // Clean command execution. SSH uses a separate exec channel (exact stdout/stderr/exit code);
    // other kinds type into the terminal and collect output until idle or a prompt regex matches.
    async run_command(p: { connId: string; command: string; timeoutMs?: number; until?: string; interactive?: boolean }) {
      const c = need(p.connId); const timeoutMs = p.timeoutMs ?? 30000;
      // Network devices over SSH (Cisco IOS etc.) often reject exec channels; `interactive: true` types into the shell instead.
      if (c.ssh && !p.interactive) {
        d.notifyUi('ai:activity', p.connId, `AI ran: ${p.command}`);
        return await new Promise((res, rej) => {
          c.ssh!.exec(p.command, (err, st) => {
            if (err) return rej(err);
            let out = '', errOut = ''; let done = false;
            const timer = setTimeout(() => { if (!done) { done = true; st.close(); res({ stdout: cap(out), stderr: cap(errOut), exitCode: null, timedOut: true }); } }, timeoutMs);
            st.on('data', (b: Buffer) => (out += b)); st.stderr.on('data', (b: Buffer) => (errOut += b));
            st.on('close', (code: number | null) => { if (done) return; done = true; clearTimeout(timer); res({ stdout: cap(out), stderr: cap(errOut), exitCode: code, timedOut: false }); });
          });
        });
      }
      const m = meta(p.connId); const from = m.base + m.log.length;
      const device = m.kind === 'serial' || m.kind === 'telnet' || (m.kind === 'ssh' && p.interactive);
      c.write(p.command + '\r');
      return await waitOutput(p.connId, from, { idleMs: 900, timeoutMs, until: p.until ?? (device ? DEVICE_PROMPT : undefined), autoPage: device });
    },

    // Send a list of config lines to a network device, one at a time, waiting for the prompt after each.
    // Stops at the first line the device rejects ("% Invalid input", "% Incomplete", "% Ambiguous", "% Error").
    async send_config_lines(p: { connId: string; lines: string[]; enterConfig?: boolean; timeoutMsPerLine?: number }) {
      const c = need(p.connId); const m = meta(p.connId);
      const lines = [...(p.enterConfig !== false ? ['configure terminal'] : []), ...p.lines, ...(p.enterConfig !== false ? ['end'] : [])];
      const transcript: { line: string; output: string }[] = [];
      d.notifyUi('ai:activity', p.connId, `AI sending ${p.lines.length} config line(s)`);
      for (const line of lines) {
        const from = m.base + m.log.length; c.write(line + '\r');
        const r = await waitOutput(p.connId, from, { idleMs: 700, timeoutMs: p.timeoutMsPerLine ?? 15000, until: DEVICE_PROMPT, autoPage: true });
        transcript.push({ line, output: r.output });
        if (/^\s*% ?(Invalid|Incomplete|Ambiguous|Error|Unknown)/mi.test(r.output)) {
          if (p.enterConfig !== false) { const f2 = m.base + m.log.length; c.write('end\r'); await waitOutput(p.connId, f2, { idleMs: 500, timeoutMs: 5000, until: DEVICE_PROMPT }); }
          return { ok: false, failedLine: line, error: r.output.trim(), transcript };
        }
        if (r.closed) return { ok: false, failedLine: line, error: `connection closed: ${r.closed}`, transcript };
        if (/\[confirm\]|\[yes\/no\]|\(y\/n\)|\[y\/n\]|[Pp]assword:|[Uu]sername:/.test(r.prompt))
          return { ok: false, failedLine: line, needsInput: r.prompt, error: `the device is asking a question after "${line}"; answer it with send_input, then send the remaining lines`, transcript };
        if (r.timedOut) return { ok: false, failedLine: line, error: 'timed out waiting for the device prompt', transcript };
      }
      return { ok: true, transcript };
    },

    async send_input(p: { connId: string; data: string; waitMs?: number }) {
      const c = need(p.connId); const m = meta(p.connId); const from = m.base + m.log.length;
      c.write(p.data.replace(/\\r/g, '\r').replace(/\\x03/g, '\x03'));
      return await waitOutput(p.connId, from, { idleMs: 600, timeoutMs: p.waitMs ?? 5000 });
    },

    async read_output(p: { connId: string; since?: number; tailChars?: number }) {
      const m = meta(p.connId); const end = m.base + m.log.length;
      const from = p.since != null ? p.since : end - (p.tailChars ?? 4000);
      return { output: cap(clean(m.log.slice(Math.max(0, from - m.base)))), cursor: end, closed: m.closed ?? null };
    },

    async close_connection(p: { connId: string }) {
      const c = d.conns.get(p.connId); c?.close();
      d.notifyUi('ai:closed', p.connId);
      return { closed: true };
    },

    async sftp_list(p: { connId: string; path?: string }) {
      const sf = await d.sftpOf(p.connId);
      const cwd = await cb<string>(k => sf.realpath(p.path || '.', k));
      const list = await cb<any[]>(k => sf.readdir(cwd, k));
      return { cwd, entries: list.map(l => ({ name: l.filename, type: l.longname[0] === 'd' ? 'dir' : l.longname[0] === 'l' ? 'link' : 'file', size: l.attrs.size, mtime: new Date(l.attrs.mtime * 1000).toISOString() })) };
    },
    async sftp_read_file(p: { connId: string; path: string; maxBytes?: number }) {
      const sf = await d.sftpOf(p.connId); const max = p.maxBytes ?? 200_000;
      const st = await cb<any>(k => sf.stat(p.path, k));
      const chunks: Buffer[] = []; let n = 0;
      await new Promise<void>((res, rej) => {
        const rs = sf.createReadStream(p.path, { start: 0, end: Math.min(st.size, max) - 1 });
        rs.on('data', (b: Buffer) => { chunks.push(b); n += b.length; }); rs.on('end', () => res()); rs.on('error', rej);
        if (st.size === 0) res();
      });
      return { path: p.path, size: st.size, truncated: st.size > max, content: Buffer.concat(chunks).toString('utf8') };
    },
    async sftp_write_file(p: { connId: string; path: string; content: string }) {
      const sf = await d.sftpOf(p.connId);
      await cb<void>(k => sf.writeFile(p.path, p.content, k as any));
      return { written: Buffer.byteLength(p.content), path: p.path };
    },
    async sftp_upload(p: { connId: string; localPath: string; remotePath: string }) {
      const sf = await d.sftpOf(p.connId); await cb<void>(k => sf.fastPut(p.localPath, p.remotePath, k as any)); return { ok: true };
    },
    async sftp_download(p: { connId: string; remotePath: string; localPath: string }) {
      const sf = await d.sftpOf(p.connId); await cb<void>(k => sf.fastGet(p.remotePath, p.localPath, k as any)); return { ok: true, localPath: p.localPath };
    },
  };
  return methods;
}

export async function startControlServer(dir: string, methods: Methods) {
  const token = randomBytes(24).toString('hex');
  const srv = http.createServer((req, res) => {
    const reply = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    const auth = Buffer.from(req.headers.authorization || ''); const want = Buffer.from('Bearer ' + token);
    if (auth.length !== want.length || !timingSafeEqual(auth, want)) return reply(401, { error: 'unauthorized' });
    if (req.method !== 'POST' || req.url !== '/rpc') return reply(404, { error: 'POST /rpc' });
    // defense in depth against browser-based requests (CSRF / DNS rebinding): only local tools, never web pages
    if (req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host || '')) return reply(403, { error: 'forbidden' });
    let body = '';
    req.on('data', c => { body += c; if (body.length > 20e6) req.destroy(); });
    req.on('end', async () => {
      try {
        const { method, params } = JSON.parse(body || '{}');
        const fn = methods[method]; if (!fn) return reply(400, { error: `unknown method ${method}`, methods: Object.keys(methods) });
        reply(200, { result: await fn(params || {}) });
      } catch (e: any) { reply(200, { error: e?.message || String(e) }); }
    });
  });
  await new Promise<void>(r => srv.listen(Number(process.env.TERMHUB_CONTROL_PORT) || 0, '127.0.0.1', () => r()));
  const port = (srv.address() as any).port;
  const file = path.join(dir, 'control.json');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
  const cleanup = () => { try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); if (j.pid === process.pid) fs.unlinkSync(file); } catch { /* gone */ } };
  process.on('exit', cleanup);
  return { port, file };
}

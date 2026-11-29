// Local QA fixtures: SSH(+SFTP) on 2222, Telnet on 2323, minimal VNC (RFB 3.8) on 15900.
// SSH login qa / qa-pass. SFTP root is a temp folder. Not for production use.
import ssh2 from 'ssh2';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exec } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pty = require('@homebridge/node-pty-prebuilt-multiarch');
const { Server, utils: { generateKeyPairSync, sftp: { STATUS_CODE, OPEN_MODE } } } = ssh2;

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'termhub-sftp-'));
fs.writeFileSync(path.join(ROOT, 'hello.txt'), 'hello from the QA sftp server\n');
fs.mkdirSync(path.join(ROOT, 'logs')); fs.writeFileSync(path.join(ROOT, 'logs', 'app.log'), 'line1\nline2\n');
const hostKey = generateKeyPairSync('ed25519').private;
const toLocal = p => path.join(ROOT, path.posix.normalize('/' + p.replace(/\\/g, '/')));
const toRemote = p => '/' + path.relative(ROOT, p).split(path.sep).join('/');

new Server({ hostKeys: [hostKey] }, client => {
  let user = '';
  // 'qa' = Linux-like box with SFTP; 'nosftp' = network-device-like box that refuses the SFTP subsystem (like Cisco)
  client.on('authentication', ctx => (ctx.method === 'password' && ['qa', 'nosftp'].includes(ctx.username) && ctx.password === 'qa-pass' ? (user = ctx.username, ctx.accept()) : ctx.reject(['password'])));
  // direct-tcpip: lets this server act as a jump host and carry port-forward tunnels
  client.on('tcpip', (accept, reject, info) => {
    const sock = net.connect(info.destPort, info.destIP === 'localhost' ? '127.0.0.1' : info.destIP);
    sock.once('connect', () => { const ch = accept(); sock.pipe(ch).pipe(sock); ch.on('error', () => sock.destroy()); sock.on('error', () => ch.close()); });
    sock.once('error', () => reject());
  });
  client.on('ready', () => client.on('session', accept => {
    const session = accept(); let ptyInfo = { cols: 80, rows: 24 }; let term;
    session.on('pty', (a, r, info) => { ptyInfo = info; a?.(); });
    session.on('window-change', (a, r, info) => { term?.resize(info.cols, info.rows); a?.(); });
    session.on('shell', a => {
      const st = a();
      term = pty.spawn('cmd.exe', [], { cols: ptyInfo.cols || 80, rows: ptyInfo.rows || 24, cwd: ROOT, env: { ...process.env, PROMPT: 'qa@testbox$G ' } });
      term.onData(d => st.write(d)); st.on('data', d => term.write(d.toString()));
      term.onExit(() => { st.exit(0); st.end(); });
      st.on('close', () => term.kill());
    });
    session.on('exec', (a, r, info) => {
      const st = a();
      exec(info.command, { cwd: ROOT, shell: 'cmd.exe' }, (err, out, errOut) => { st.write(out); st.stderr.write(errOut); st.exit(err ? err.code ?? 1 : 0); st.end(); });
    });
    session.on('sftp', (a, r) => {
      if (user === 'nosftp') return r();
      const sf = a(); const handles = new Map(); let hid = 0;
      const H = v => { const b = Buffer.alloc(4); b.writeUInt32BE(++hid); handles.set(hid, v); return b; };
      const G = b => handles.get(b.readUInt32BE(0));
      const attrs = s => ({ mode: s.mode | (s.isDirectory() ? 0o40000 : 0o100000), uid: 0, gid: 0, size: s.size, atime: s.atimeMs / 1000 | 0, mtime: s.mtimeMs / 1000 | 0 });
      const fail = (id, e) => sf.status(id, e?.code === 'ENOENT' ? STATUS_CODE.NO_SUCH_FILE : STATUS_CODE.FAILURE, e?.message);
      sf.on('REALPATH', (id, p) => { const l = toLocal(p === '.' ? '/' : p); sf.name(id, [{ filename: toRemote(l), longname: toRemote(l), attrs: {} }]); });
      const statH = (id, p) => fs.stat(toLocal(p), (e, s) => (e ? fail(id, e) : sf.attrs(id, attrs(s))));
      sf.on('STAT', statH); sf.on('LSTAT', statH);
      sf.on('OPENDIR', (id, p) => fs.readdir(toLocal(p), (e, names) => (e ? fail(id, e) : sf.handle(id, H({ dir: toLocal(p), names, done: false })))));
      sf.on('READDIR', (id, h) => {
        const d = G(h); if (!d || d.done) return sf.status(id, STATUS_CODE.EOF); d.done = true;
        sf.name(id, d.names.map(n => { const s = fs.statSync(path.join(d.dir, n)); return { filename: n, longname: `${s.isDirectory() ? 'd' : '-'}rw-r--r-- 1 qa qa ${s.size} Jan 1 00:00 ${n}`, attrs: attrs(s) }; }));
      });
      sf.on('OPEN', (id, p, flags) => {
        const f = flags & OPEN_MODE.WRITE ? (flags & OPEN_MODE.APPEND ? 'a' : 'w') : 'r';
        fs.open(toLocal(p), f, (e, fd) => (e ? fail(id, e) : sf.handle(id, H({ fd }))));
      });
      sf.on('READ', (id, h, off, len) => { const { fd } = G(h); const b = Buffer.alloc(len); fs.read(fd, b, 0, len, off, (e, n) => (e ? fail(id, e) : n ? sf.data(id, b.subarray(0, n)) : sf.status(id, STATUS_CODE.EOF))); });
      sf.on('WRITE', (id, h, off, data) => fs.write(G(h).fd, data, 0, data.length, off, e => (e ? fail(id, e) : sf.status(id, STATUS_CODE.OK))));
      sf.on('FSTAT', (id, h) => fs.fstat(G(h).fd, (e, s) => (e ? fail(id, e) : sf.attrs(id, attrs(s)))));
      sf.on('FSETSTAT', id => sf.status(id, STATUS_CODE.OK)); sf.on('SETSTAT', id => sf.status(id, STATUS_CODE.OK));
      sf.on('CLOSE', (id, h) => { const v = G(h); handles.delete(h.readUInt32BE(0)); if (v?.fd != null) fs.close(v.fd, () => sf.status(id, STATUS_CODE.OK)); else sf.status(id, STATUS_CODE.OK); });
      sf.on('MKDIR', (id, p) => fs.mkdir(toLocal(p), e => (e ? fail(id, e) : sf.status(id, STATUS_CODE.OK))));
      sf.on('RMDIR', (id, p) => fs.rmdir(toLocal(p), e => (e ? fail(id, e) : sf.status(id, STATUS_CODE.OK))));
      sf.on('REMOVE', (id, p) => fs.unlink(toLocal(p), e => (e ? fail(id, e) : sf.status(id, STATUS_CODE.OK))));
    });
  }));
  client.on('error', () => {});
}).listen(2222, '127.0.0.1', () => console.log('ssh 2222 root', ROOT));

// Telnet: Cisco-IOS-like console emulator (user/priv/config modes, --More-- paging, % Invalid input)
net.createServer(s => {
  s.write(Buffer.from([255, 251, 1, 255, 251, 3])); // IAC WILL ECHO, IAC WILL SGA
  const cfg = ['hostname router', 'interface GigabitEthernet0/1', ' no ip address', ' shutdown'];
  for (let i = 0; i < 60; i++) cfg.push(`access-list 10 permit 10.0.${i}.0 0.0.0.255`);
  let mode = 'user'; let iface = ''; let pager = null; let line = '';
  const prompt = () => (mode === 'user' ? 'router>' : mode === 'priv' ? 'router#' : mode === 'if' ? 'router(config-if)#' : 'router(config)#');
  const page = lines => { pager = lines; flush(); };
  const flush = () => { const chunk = pager.splice(0, 20); s.write(chunk.join('\r\n') + '\r\n'); if (pager.length) s.write(' --More-- '); else { pager = null; s.write(prompt()); } };
  const run = cmd => {
    const c = cmd.trim();
    if (!c) return s.write(prompt());
    if (mode === 'user' && c === 'enable') { mode = 'priv'; return s.write(prompt()); }
    if (/^show version$/.test(c)) return s.write('Cisco IOS Software, QA-OS 1.0, uptime 5 days\r\n' + prompt());
    if (/^sh(ow)? ip int(erface)? br(ief)?$/.test(c)) return s.write([
      'Interface              IP-Address      OK? Method Status                Protocol',
      'GigabitEthernet0/0     192.0.2.1       YES NVRAM  up                    up',
      'GigabitEthernet0/1     198.51.100.1    YES NVRAM  up                    up',
      'GigabitEthernet0/2     unassigned      YES unset  administratively down down',
      'GigabitEthernet0/3     203.0.113.9     YES NVRAM  down                  down',
      'Loopback0              10.255.0.1      YES NVRAM  up                    up', ''].join('\r\n') + prompt());
    if (/^show run(ning-config)?$/.test(c) && mode !== 'user') return page(['Building configuration...', '!', ...cfg, 'end']);
    if (/^conf(igure)? t(erminal)?$/.test(c) && mode === 'priv') { mode = 'config'; return s.write('Enter configuration commands, one per line.  End with CNTL/Z.\r\n' + prompt()); }
    if (c === 'end' && (mode === 'config' || mode === 'if')) { mode = 'priv'; return s.write(prompt()); }
    if (c === 'exit' && mode === 'if') { mode = 'config'; return s.write(prompt()); }
    if (mode === 'config' && /^interface \S+$/.test(c)) { iface = c; mode = 'if'; if (!cfg.includes(c)) cfg.push(c); return s.write(prompt()); }
    if (mode === 'config' && /^hostname \S+$/.test(c)) { cfg[0] = c; return s.write(prompt()); }
    if (mode === 'if' && /^(description .+|no shutdown|shutdown|ip address \d+\.\d+\.\d+\.\d+ \d+\.\d+\.\d+\.\d+)$/.test(c)) { let at = cfg.indexOf(iface) + 1; while (at < cfg.length && cfg[at].startsWith(' ')) at++; cfg.splice(at, 0, ' ' + c); return s.write(prompt()); }
    if (/^(write( memory)?|copy run(ning-config)? start(up-config)?)$/.test(c) && mode === 'priv') return s.write('Building configuration...\r\n[OK]\r\n' + prompt());
    s.write(`${' '.repeat(prompt().length + 1)}^\r\n% Invalid input detected at '^' marker.\r\n\r\n` + prompt());
  };
  s.write('\r\nQA telnet router\r\n\r\nUser Access Verification\r\n' + prompt());
  s.on('data', b => {
    for (const c of b) {
      if (c === 255) return; // ignore negotiation replies
      if (pager) { if (c === 32) { s.write('\r          \r'); flush(); } else if (c === 113) { pager = null; s.write('\r\n' + prompt()); } continue; }
      if (c === 13) { const cmd = line; line = ''; s.write('\r\n'); run(cmd); }
      else if (c === 10 || c === 0) { /* skip */ }
      else { line += String.fromCharCode(c); s.write(Buffer.from([c])); }
    }
  });
  s.on('error', () => {});
}).listen(2323, '127.0.0.1', () => console.log('telnet 2323'));

// Minimal RFB 3.8 server, no auth, 320x200 gradient framebuffer
net.createServer(s => {
  const W = 320, Hh = 200; let stage = 0;
  s.write('RFB 003.008\n');
  s.on('data', b => {
    if (stage === 0) { stage = 1; s.write(Buffer.from([1, 1])); return; }                 // 1 security type: None
    if (stage === 1) { stage = 2; s.write(Buffer.from([0, 0, 0, 0])); return; }           // SecurityResult OK
    if (stage === 2) {                                                                     // ClientInit -> ServerInit
      stage = 3; const name = Buffer.from('QA VNC');
      const si = Buffer.alloc(24); si.writeUInt16BE(W, 0); si.writeUInt16BE(Hh, 2);
      Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]).copy(si, 4); si.writeUInt32BE(name.length, 20);
      s.write(Buffer.concat([si, name])); return;
    }
    for (let i = 0; i < b.length; i++) if (b[i] === 3 && i + 10 <= b.length) {             // FramebufferUpdateRequest
      if (b[i + 1] === 1) { if (s.sentFull) break; }                                          // incremental: nothing changed
      s.sentFull = true;
      const hdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 0, W >> 8, W & 255, Hh >> 8, Hh & 255, 0, 0, 0, 0]);
      const px = Buffer.alloc(W * Hh * 4);
      for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; px[o] = x * 255 / W; px[o + 1] = y * 255 / Hh; px[o + 2] = 160; }
      s.write(Buffer.concat([hdr, px])); break;
    }
  });
  s.on('error', () => {});
}).listen(15900, '127.0.0.1', () => console.log('vnc 15900'));

// ---- legacy SSH (old Cisco IOS): only DH group1/group14-sha1, ssh-rsa, CBC ciphers, hmac-sha1 ----
const legacyKey = generateKeyPairSync('rsa', { bits: 2048 }).private;
new Server({ hostKeys: [legacyKey], algorithms: {
  kex: ['diffie-hellman-group1-sha1', 'diffie-hellman-group14-sha1'], serverHostKey: ['ssh-rsa'],
  cipher: ['aes128-cbc', '3des-cbc'], hmac: ['hmac-sha1'], compress: ['none'] } }, client => {
  client.on('authentication', ctx => (ctx.method === 'password' && ctx.username === 'qa' && ctx.password === 'qa-pass' ? ctx.accept() : ctx.reject(['password'])));
  client.on('ready', () => client.on('session', accept => {
    const session = accept();
    session.on('pty', a => a?.()); session.on('window-change', a => a?.());
    session.on('sftp', (a, r) => r());
    session.on('shell', a => {
      const ch = a(); ch.write('\r\nLEGACY-SW#'); let line = '';
      ch.on('data', d => { for (const c of d.toString()) { if (c === '\r') { ch.write(`\r\n${line === 'show version' ? 'Cisco IOS Software, C2960 legacy\r\n' : ''}LEGACY-SW#`); line = ''; } else { line += c; ch.write(c); } } });
    });
  }));
  client.on('error', () => {});
}).listen(2224, '127.0.0.1', () => console.log('legacy ssh 2224'));

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
// @ts-ignore - noVNC ships untyped ESM
import RFB from '@novnc/novnc';
import type { Session, OpenResult, FileEntry, Kind } from '../shared';
import { initClaudePanel } from './claude';
import { initExtras, highlight } from './extras';
let extras: Awaited<ReturnType<typeof initExtras>> | null = null;

declare global { interface Window { api: any } }
const api = window.api;
const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector(s) as T;
const h = (tag: string, attrs: Record<string, any> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) k.startsWith('on') ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  e.append(...kids); return e;
};
const status = (t: string) => { $('#status').textContent = t; };

// ---------------- tabs ----------------
interface Tab { id: string; title: string; kind?: string; conn?: string; term?: Terminal; fit?: FitAddon; tabEl: HTMLElement; pane: HTMLElement; dead?: boolean; closed?: boolean; rfb?: any; sftp?: boolean; sftpPanel?: HTMLElement; orig?: Session; retryEl?: HTMLElement }
const tabs: Tab[] = [];
let active: Tab | null = null;

function activate(t: Tab) {
  active = t;
  api.setActive(t.conn ?? null);
  ($('#btn-break') as HTMLButtonElement).disabled = t.kind !== 'serial' || !!t.dead;
  refreshFilesBtn();
  extras?.refreshLog();
  for (const x of tabs) { x.tabEl.classList.toggle('active', x === t); x.pane.classList.toggle('active', x === t); }
  $('#welcome').style.display = tabs.length ? 'none' : '';
  requestAnimationFrame(() => { t.fit?.fit(); t.term?.focus(); });
}
function closeTab(t: Tab) {
  t.closed = true;
  if (t.conn) api.close(t.conn);
  t.rfb?.disconnect(); t.term?.dispose();
  t.tabEl.remove(); t.pane.remove();
  tabs.splice(tabs.indexOf(t), 1);
  if (active === t) {
    const n = tabs[tabs.length - 1];
    if (n) activate(n);
    else {
      // last tab closed: nothing is active, so reset the toolbar (Files/Break/Log must not stay enabled)
      active = null; api.setActive(null);
      ($('#btn-break') as HTMLButtonElement).disabled = true;
      refreshFilesBtn(); extras?.refreshLog();
      $('#welcome').style.display = '';
    }
  }
}
function newTab(title: string): Tab {
  const t = { id: crypto.randomUUID(), title } as Tab;
  t.tabEl = h('div', { class: 'tab', onclick: () => activate(t), onauxclick: (e: MouseEvent) => e.button === 1 && closeTab(t) },
    h('span', { class: 'ttl' }, title), h('span', { class: 'x', title: 'Close', onclick: (e: Event) => { e.stopPropagation(); closeTab(t); } }, '✕'));
  t.pane = h('div', { class: 'pane' });
  $('#tabs').append(t.tabEl); $('#panes').append(t.pane);
  tabs.push(t); activate(t);
  return t;
}
const byConn = (c: string) => tabs.find(t => t.conn === c);
// A tab whose connection ended: mark it and, if it is the visible one, reset Files/Log/Break.
function markDead(t: Tab) {
  t.dead = true; t.tabEl.classList.add('dead'); showRetry(t);
  if (t.sftpPanel) { t.sftpPanel.remove(); t.sftpPanel = undefined; t.fit?.fit(); }
  if (t === active) { ($('#btn-break') as HTMLButtonElement).disabled = true; refreshFilesBtn(); extras?.refreshLog(); }
}

// Dead tab: offer to reopen the same session in the same tab.
function showRetry(t: Tab) {
  if (!t.orig || t.closed || t.retryEl) return;
  const btn = h('button', { class: 'retry-btn', title: 'Reconnect this session', onclick: () => { connect(t.orig!, t); } }, '↻ Reconnect');
  t.retryEl = h('div', { class: 'retry' }, h('span', {}, 'Session disconnected'), btn);
  t.pane.append(t.retryEl);
}
// Reset a dead tab so connect() can reuse it.
function resetTab(t: Tab) {
  try { t.rfb?.disconnect(); } catch { /* already gone */ }
  t.rfb = undefined; t.term?.dispose(); t.term = undefined; t.fit = undefined;
  if (t.conn) api.close(t.conn);
  t.conn = undefined; t.sftpPanel = undefined; t.sftp = false; t.retryEl = undefined;
  t.pane.replaceChildren(); t.dead = false; t.tabEl.classList.remove('dead');
}

api.onData((c: string, d: string) => byConn(c)?.term?.write(highlight(d)));
api.onClosed((c: string, why: string) => {
  const t = byConn(c); if (!t) return;
  markDead(t);
  t.term?.write(`\r\n\x1b[31m[${why}]\x1b[0m\r\n`);
  status(`${t.title}: ${why}`);
});

function makeTerminal(t: Tab, host: HTMLElement) {
  const term = new Terminal({ cursorBlink: true, fontFamily: 'Cascadia Mono, Consolas, monospace', fontSize: 14, scrollback: 10000,
    theme: { background: '#1e1f22' }, allowProposedApi: true });
  const fit = new FitAddon(); term.loadAddon(fit); term.open(host);
  t.term = term; t.fit = fit;
  // app shortcuts are handled by the document listener; xterm must not also type them into the device
  term.attachCustomKeyEventHandler(e => !((e.ctrlKey || e.metaKey) && (e.key === 'Tab' || (e.shiftKey && ['T', 'W', 'A', 'B'].includes(e.key.toUpperCase())))));
  term.onData(d => {
    if (($('#multiexec') as HTMLInputElement).checked) { for (const x of tabs) if (x.conn && x.term && !x.dead) api.write(x.conn, d); }
    else if (t.conn && !t.dead) api.write(t.conn, d);
  });
  term.onResize(({ cols, rows }) => t.conn && api.resize(t.conn, cols, rows));
  // copy on select, paste on right-click (MobaXterm-style ergonomics)
  term.onSelectionChange(() => { const s = term.getSelection(); if (s) navigator.clipboard.writeText(s).catch(() => {}); });
  host.addEventListener('contextmenu', async e => { e.preventDefault(); const txt = await navigator.clipboard.readText().catch(() => ''); if (txt && t.conn) api.write(t.conn, txt); });
  new ResizeObserver(() => { if (t.pane.classList.contains('active')) fit.fit(); }).observe(host);
}

// ---------------- SFTP panel ----------------
function makeSftp(t: Tab, panel: HTMLElement, onFail: (msg: string) => void) {
  let cwd = '.'; let sel: FileEntry | null = null;
  const cwdEl = h('div', { class: 'cwd' }, '…'); const list = h('ul');
  const join = (a: string, b: string) => (a.endsWith('/') ? a + b : a + '/' + b);
  let first = true;
  const load = async (dir: string) => {
    try {
      const r = await api.sftpList(t.conn, dir); cwd = r.cwd; sel = null; cwdEl.textContent = cwd; list.replaceChildren();
      if (cwd !== '/') list.append(h('li', { ondblclick: () => load(join(cwd, '..')) }, h('span', {}, '📁 ..')));
      for (const f of r.entries as FileEntry[]) {
        const li = h('li', { title: f.name,
          onclick: () => { list.querySelectorAll('.sel').forEach(x => x.classList.remove('sel')); li.classList.add('sel'); sel = f; },
          ondblclick: () => (f.dir ? load(join(cwd, f.name)) : download(f)) },
          h('span', {}, (f.dir ? '📁 ' : '📄 ') + f.name), h('span', { class: 'sz' }, f.dir ? '' : fmt(f.size)));
        list.append(li);
      }
      first = false;
    } catch (e: any) {
      const msg = String(e.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
      if (first) onFail(msg); else status('SFTP: ' + msg);
    }
  };
  const download = async (f: FileEntry) => {
    try { const p = await api.sftpDownload(t.conn, join(cwd, f.name)); if (p) status(`Downloaded ${f.name} → ${p}`); }
    catch (e: any) { status(`SFTP download failed: ${cleanErr(e)}`); }
  };
  const bar = h('div', { class: 'bar' },
    h('button', { title: 'Refresh', onclick: () => load(cwd) }, '⟳'),
    h('button', { title: 'Upload', onclick: async () => {
      try { const n = await api.sftpUpload(t.conn, cwd); if (n.length) { status(`Uploaded ${n.join(', ')}`); load(cwd); } }
      catch (e: any) { status(`SFTP upload failed: ${cleanErr(e)}`); load(cwd); } } }, '⬆ Upload'),
    h('button', { title: 'Download selected', onclick: () => sel && !sel.dir && download(sel) }, '⬇'),
    h('button', { title: 'New folder', onclick: async () => { const n = await ask('New folder name'); if (n) { await api.sftpMkdir(t.conn, join(cwd, n)).catch((e: any) => status(`SFTP: ${cleanErr(e)}`)); load(cwd); } } }, '＋📁'),
    h('button', { title: 'Delete selected', onclick: async () => { if (sel && await confirmBox(`Delete ${sel.name}?`)) { await api.sftpDelete(t.conn, join(cwd, sel.name), sel.dir).catch((e: any) => status(`SFTP: ${cleanErr(e)}`)); load(cwd); } } }, '🗑'));
  panel.append(bar, cwdEl, list);
  load('.');
}
const fmt = (n: number) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' K' : (n / 1048576).toFixed(1) + ' M');

// small in-page prompt/confirm (Electron disables window.prompt)
function ask(label: string, secret = false): Promise<string | null> {
  return new Promise(res => {
    const inp = h('input', secret ? { type: 'password', class: 'ask' } : { class: 'ask' }) as HTMLInputElement;
    // Enter must mean OK: Cancel is type="button" so it is never the form's default (submit) button.
    const cancel = h('button', { type: 'button' }, 'Cancel');
    const d = h('dialog', {}, h('form', { method: 'dialog' }, h('p', {}, label), inp,
      h('menu', {}, cancel, h('button', { value: 'ok' }, 'OK')))) as HTMLDialogElement;
    cancel.addEventListener('click', () => d.close(''));
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok'); } });
    d.addEventListener('close', () => { res(d.returnValue === 'ok' ? (secret ? inp.value : inp.value.trim()) : null); d.remove(); });
    document.body.append(d); d.showModal(); inp.focus();
  });
}
function confirmBox(label: string): Promise<boolean> {
  return new Promise(res => {
    const d = h('dialog', {}, h('form', { method: 'dialog' }, h('p', {}, label),
      h('menu', {}, h('button', { value: '' }, 'Cancel'), h('button', { value: 'ok' }, 'Delete')))) as HTMLDialogElement;
    d.addEventListener('close', () => { res(d.returnValue === 'ok'); d.remove(); });
    document.body.append(d); d.showModal();
  });
}

// ---------------- connect ----------------
const AUTH_FAILED = /authentication|all configured|permission denied|invalid username/i;
const cleanErr = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

async function connect(s: Session, reuse?: Tab) {
  const orig = s;                                  // record as listed (secrets are never sent to the renderer)
  let remember: (() => Promise<void>) | undefined; // typed secrets are stored only AFTER the login worked, never before
  // Shared credential (e.g. imported from a MobaXterm "[CredentialName]" username): ask for its missing username/password once
  if (s.kind === 'ssh' && s.credentialId && !s.password) {
    const cred = (await api.creds()).find((c: any) => c.id === s.credentialId);
    if (cred && (!cred.username || !cred.hasPassword)) {
      let username: string | null | undefined = cred.username;
      if (!username) { username = await ask(`Username for credential "${cred.name}" (used by ${cred.sessions} sessions)`); if (!username) return; }
      const pw = cred.hasPassword ? '' : await ask(`Password for ${username} — credential "${cred.name}", used by ${cred.sessions} sessions (saved encrypted after a successful login)`, true);
      if (pw === null) return;
      s = { ...s, username, password: pw || undefined };
      remember = async () => { await api.saveCred({ id: cred.id, name: cred.name, username, password: pw || undefined }); refresh(); };
    }
  }
  // Imported (or password-less) SSH sessions: ask once, store encrypted once the login worked
  else if (s.kind === 'ssh' && s.id && !(s as any).hasPassword && !s.privateKeyPath && !s.password) {
    let username: string | null | undefined = s.username;
    if (!username) { username = await ask(`Username for ${s.host}`); if (!username) return; }
    const pw = await ask(`Password for ${username}@${s.host} (saved encrypted after a successful login)`, true);
    if (pw === null) return;
    s = { ...s, username, password: pw || undefined };
    remember = async () => { await api.saveSession({ ...orig, username, password: pw || undefined }); refresh(); };
  }
  if (reuse?.closed) return;
  const t = reuse ?? newTab(s.name || s.kind);
  if (reuse) { resetTab(t); activate(t); }
  t.orig = orig;
  t.kind = s.kind;
  if (active === t) ($('#btn-break') as HTMLButtonElement).disabled = s.kind !== 'serial';
  status(`Connecting to ${s.name}…`);
  let r: OpenResult;
  for (let attempt = 0; ; attempt++) {
    try { r = await api.open(s); }
    catch (e: any) {
      if (t.closed) return;                        // user closed the tab while it was connecting
      const msg = cleanErr(e);
      // Wrong/missing login: offer to type it again (up to 3 times) instead of leaving the session stuck with a bad saved secret.
      // A jump-host failure is not fixed by the target's password, so it is reported as is.
      if (s.kind === 'ssh' && !s.privateKeyPath && AUTH_FAILED.test(msg) && !/^Jump host /.test(msg) && attempt < 3) {
        status(`${s.name}: ${msg}`);
        // the username may live in the shared credential rather than on the session
        let username: string | null | undefined = s.username
          || (orig.credentialId ? (await api.creds()).find((c: any) => c.id === orig.credentialId)?.username : undefined);
        if (!username || /invalid username/i.test(msg)) {
          username = await ask(`Login failed (${msg}).\nUsername for ${s.host}`);
          if (!username) return failTab(t, s, msg);
        }
        const pw = await ask(`Login failed (${msg}).\nPassword for ${username}@${s.host} — Cancel to give up`, true);
        if (t.closed) return;
        if (pw === null) return failTab(t, s, msg);
        s = { ...s, username, password: pw || undefined };
        const credId = orig.credentialId;
        remember = async () => {
          if (credId) { const c = (await api.creds()).find((x: any) => x.id === credId); if (c) await api.saveCred({ id: c.id, name: c.name, username, password: pw || undefined }); }
          else if (orig.id) await api.saveSession({ ...orig, username, password: pw || undefined });
          refresh();
        };
        status(`Connecting to ${s.name}…`);
        continue;
      }
      return failTab(t, s, msg);
    }
    if (t.closed) { api.close(r.connId); return; } // opened after the tab was closed: don't leave a hidden live session
    break;
  }
  attach(t, s, r);
  if (remember) await remember().catch((e: any) => status(`${s.name}: connected, but saving the login failed: ${cleanErr(e)}`));
}
function failTab(t: Tab, s: Session, msg: string) {
  t.dead = true; t.tabEl.classList.add('dead');
  t.pane.append(h('div', { class: 'info' }, `Connection failed: ${msg}`));
  showRetry(t);
  status(`${s.name}: failed`);
}

// Wire a tab to an already-open connection (used for user-opened and AI-opened sessions).
function attach(t: Tab, s: Session, r: OpenResult) {
  t.conn = r.connId;
  if (active === t) api.setActive(t.conn);
  if (s.kind === 'rdp') { t.pane.append(h('div', { class: 'info' }, r.info || '')); status(r.info || ''); return; }
  if (s.kind === 'vnc') {
    const box = h('div', { class: 'vnc' }); t.pane.append(box);
    const rfb = new RFB(box, r.wsUrl, { credentials: { password: r.vncPassword || '' } });
    rfb.scaleViewport = true; rfb.resizeSession = true; t.rfb = rfb;
    rfb.addEventListener('connect', () => status(`${s.name}: VNC connected`));
    rfb.addEventListener('disconnect', () => { markDead(t); status(`${s.name}: VNC disconnected`); });
    rfb.addEventListener('credentialsrequired', async () => { const p = await ask('VNC password', true); rfb.sendCredentials({ password: p || '' }); });
    return;
  }
  t.sftp = !!r.sftp; // file panel is opened on demand with 📁 Files (network devices usually have no SFTP)
  const termHost = h('div', { class: 'term' }); t.pane.append(termHost);
  makeTerminal(t, termHost);
  requestAnimationFrame(() => { t.fit!.fit(); api.resize(t.conn, t.term!.cols, t.term!.rows); t.term!.focus(); });
  if (r.info) {
    t.term!.write(`\x1b[33m${r.info}\x1b[0m\r\n`);
    t.tabEl.title = r.info.replace(/\r/g, ''); // stays visible even if the server clears the screen
  }
  if (r.logFile) t.term!.write(`\x1b[90m[logging to ${r.logFile}]\x1b[0m\r\n`);
  if (active === t) { extras?.refreshLog(); refreshFilesBtn(); }
  status(`${s.name}: connected${r.info ? ' · ' + r.info.replace(/\r?\n\s*/g, ' ') : ''}`);
}

api.onAiOpened((s: Session, r: OpenResult) => {
  const t = newTab('🤖 ' + (s.name || s.kind)); t.tabEl.title = 'Opened by AI agent'; t.kind = s.kind;
  ($('#btn-break') as HTMLButtonElement).disabled = s.kind !== 'serial';
  attach(t, s, r); status(`AI agent opened ${s.name}`);
});
api.onAiClosed((c: string) => { const t = byConn(c); if (t) { markDead(t); status(`AI agent closed ${t.title}`); } });
api.onAiActivity((c: string, msg: string) => { const t = byConn(c); if (t) { t.term?.write(`\r\n\x1b[35m[${msg}]\x1b[0m\r\n`); status(`${t.title}: ${msg}`); } });

// ---------------- sessions sidebar & editor ----------------
const KIND_LABEL: Record<Kind, string> = { ssh: 'SSH', telnet: 'TELNET', serial: 'SERIAL', local: 'LOCAL', rdp: 'RDP', vnc: 'VNC' };
const DEF_PORT: Partial<Record<Kind, number>> = { ssh: 22, telnet: 23, rdp: 3389, vnc: 5900 };
let sessions: Session[] = [];

// Folder tree: "A / B" folder paths become nested folders. Collapsed by default; open folders are remembered.
interface FolderNode { name: string; path: string; folders: Map<string, FolderNode>; items: Session[]; count: number }
const OPEN_KEY = 'termhub.openFolders';
const openFolders = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(OPEN_KEY) || '[]'); } catch { return []; } })());
const saveOpen = () => { try { localStorage.setItem(OPEN_KEY, JSON.stringify([...openFolders])); } catch { /* storage unavailable */ } };
const openPath = (folder: string) => { const parts = (folder || 'Sessions').split(' / '); for (let i = 1; i <= parts.length; i++) openFolders.add(parts.slice(0, i).join(' / ')); saveOpen(); };

function buildTree(list: Session[]): FolderNode {
  const root: FolderNode = { name: '', path: '', folders: new Map(), items: [], count: 0 };
  for (const s of list) {
    let node = root; node.count++;
    for (const part of (s.folder || 'Sessions').split(' / ').map(p => p.trim()).filter(Boolean)) {
      const path = node.path ? `${node.path} / ${part}` : part;
      if (!node.folders.has(part)) node.folders.set(part, { name: part, path, folders: new Map(), items: [], count: 0 });
      node = node.folders.get(part)!; node.count++;
    }
    node.items.push(s);
  }
  return root;
}

function renderFolder(node: FolderNode, depth: number, filtering: boolean): HTMLElement[] {
  const out: HTMLElement[] = [];
  const pad = (d: number) => `padding-left:${6 + d * 14}px`;
  for (const f of [...node.folders.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
    const open = filtering || openFolders.has(f.path);
    const kids = h('ul', { class: 'kids' }, ...renderFolder(f, depth + 1, filtering));
    const li = h('li', { class: 'fold' + (open ? ' open' : ''), 'data-path': f.path },
      h('div', { class: 'fhead', style: pad(depth), title: f.path,
        onclick: () => {
          if (filtering) return;
          const now = !li.classList.contains('open'); li.classList.toggle('open', now);
          now ? openFolders.add(f.path) : openFolders.delete(f.path); saveOpen();
        } },
        h('span', { class: 'chev' }, '▸'), h('span', { class: 'ficon' }, open ? '📂' : '📁'),
        h('span', { class: 'fname' }, f.name), h('span', { class: 'cnt' }, String(f.count))),
      kids);
    li.querySelector('.fhead')!.addEventListener('click', () => { li.querySelector('.ficon')!.textContent = li.classList.contains('open') ? '📂' : '📁'; });
    out.push(li);
  }
  for (const s of node.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })))
    out.push(h('li', { class: 'sess', style: pad(depth), 'data-id': s.id, ondblclick: () => connect(s),
      title: `${s.name}${s.host ? `\n${s.username ? s.username + '@' : ''}${s.host}${s.port ? ':' + s.port : ''}` : s.serialPath ? `\n${s.serialPath} @ ${s.baudRate ?? 9600}` : ''}\nDouble-click to connect` },
      h('span', { class: `k k-${s.kind}` }, KIND_LABEL[s.kind]), h('span', { class: 'sname' }, s.name),
      h('span', { class: 'act', ondblclick: (e: Event) => e.stopPropagation() },
        h('button', { title: 'Edit', onclick: (e: Event) => { e.stopPropagation(); edit(s); } }, '✎'),
        h('button', { title: 'Delete', onclick: async (e: Event) => { e.stopPropagation(); if (await confirmBox(`Delete session "${s.name}"?`)) { await api.deleteSession(s.id); refresh(); } } }, '🗑'))));
  return out;
}

async function refresh() {
  sessions = await api.listSessions();
  const q = ($('#filter') as HTMLInputElement).value.trim().toLowerCase();
  const list = sessions.filter(s => !q || `${s.name} ${s.host ?? ''} ${s.folder} ${s.serialPath ?? ''}`.toLowerCase().includes(q));
  const tree = buildTree(list);
  $('#tree').replaceChildren(...renderFolder(tree, 0, !!q));
  $('#tree-info').textContent = q ? `${list.length} of ${sessions.length} sessions` : `${sessions.length} sessions`;
  if (q && !list.length) $('#tree').append(h('li', { class: 'empty' }, 'No sessions match'));
}
const setAllFolders = (open: boolean) => {
  if (open) document.querySelectorAll<HTMLElement>('#tree .fold').forEach(f => openFolders.add(f.dataset.path!)); else openFolders.clear();
  saveOpen(); refresh();
};

const dlg = $<HTMLDialogElement>('#dlg'); const form = $<HTMLFormElement>('#form');
const showFor = () => {
  const k = (form.elements.namedItem('kind') as HTMLSelectElement).value;
  form.querySelectorAll<HTMLElement>('[data-k]').forEach(l => (l.style.display = l.dataset.k!.split(' ').includes(k) ? '' : 'none'));
  const port = form.elements.namedItem('port') as HTMLInputElement; port.placeholder = String(DEF_PORT[k as Kind] ?? '');
  // required only for the fields this kind actually uses (a hidden required field would block submit)
  (form.elements.namedItem('host') as HTMLInputElement).required = ['ssh', 'telnet', 'rdp', 'vnc'].includes(k);
  (form.elements.namedItem('serialPath') as HTMLInputElement).required = k === 'serial';
};
(form.elements.namedItem('kind') as HTMLSelectElement).addEventListener('change', showFor);
let editing: Session | null = null;

async function edit(s?: Session) {
  editing = s ?? null; form.reset();
  $('#dlg-title').textContent = s ? `Edit ${s.name}` : 'New session';
  // jump host choices: every other saved SSH session
  const jumpSel = form.elements.namedItem('jumpSessionId') as HTMLSelectElement;
  jumpSel.replaceChildren(h('option', { value: '' }, '— direct —'),
    ...sessions.filter(x => x.kind === 'ssh' && x.id !== s?.id).sort((a, b) => a.name.localeCompare(b.name)).map(x => h('option', { value: x.id }, `${x.name}${x.host ? ` (${x.host})` : ''}`)));
  const credSel = form.elements.namedItem('credentialId') as HTMLSelectElement;
  credSel.replaceChildren(h('option', { value: '' }, '— this session only —'),
    ...(await api.creds()).map((c: any) => h('option', { value: c.id }, `${c.name}${c.username ? ` (${c.username})` : ''}`)));
  if (s) for (const [k, v] of Object.entries(s)) {
    const el = form.elements.namedItem(k) as HTMLInputElement | null;
    if (!el || v == null || k === 'password' || k === 'passphrase') continue;
    if (el.type === 'checkbox') el.checked = !!v; else el.value = String(v);
  }
  // keep uncommon serial values (e.g. 4800 or 230400 from a MobaXterm import) instead of resetting them
  for (const k of ['baudRate', 'dataBits'] as const) {
    const sel = form.elements.namedItem(k) as HTMLSelectElement; const v = s?.[k];
    if (v && ![...sel.options].some(o => o.value === String(v))) { sel.append(h('option', {}, String(v))); sel.value = String(v); }
  }
  const ports: string[] = await api.serialPorts();
  $('#ports').replaceChildren(...ports.map(p => h('option', { value: p })));
  dlg.returnValue = ''; showFor(); dlg.showModal();
}
dlg.addEventListener('close', async () => {
  if (dlg.returnValue !== 'save' && dlg.returnValue !== 'connect') return;
  const f = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const kind = f.kind as Kind;
  const s: Session = { id: editing?.id ?? '', name: f.name, folder: f.folder, kind,
    host: f.host || undefined, port: f.port ? Number(f.port) : DEF_PORT[kind], username: f.username || undefined,
    password: f.password || undefined, privateKeyPath: f.privateKeyPath || undefined, passphrase: f.passphrase || undefined,
    serialPath: f.serialPath || undefined, shell: f.shell || undefined,
    logToFile: f.logToFile === 'on' || undefined,
    credentialId: (kind === 'ssh' || kind === 'rdp') && f.credentialId ? f.credentialId : undefined,
    ...(kind === 'ssh' ? { jumpSessionId: f.jumpSessionId || undefined, tunnels: f.tunnels?.trim() || undefined } : {}),
    ...(kind === 'serial' ? { baudRate: Number(f.baudRate), dataBits: Number(f.dataBits) as 8, stopBits: Number(f.stopBits) as 1,
      parity: f.parity as Session['parity'], flowControl: f.flowControl as Session['flowControl'] } : {}) };
  const action = dlg.returnValue;
  try { s.id = await api.saveSession(s); }
  catch (e: any) { status(`Session not saved: ${cleanErr(e)}`); return; }
  openPath(s.folder); // make the saved session visible
  await refresh();
  if (action === 'connect') connect(s.password ? s : sessions.find(x => x.id === s.id) ?? s);
});

$('#btn-new').addEventListener('click', () => edit());
// Cancel/Close are plain buttons: Enter in a field must trigger the primary action, never Cancel
document.querySelectorAll<HTMLButtonElement>('dialog button[data-close]').forEach(b =>
  b.addEventListener('click', () => b.closest('dialog')!.close(b.dataset.close)));
$('#btn-local').addEventListener('click', () => connect({ id: '', name: 'Local shell', folder: '', kind: 'local' }));
$('#filter').addEventListener('input', refresh);
$('#filter').addEventListener('keydown', e => { if ((e as KeyboardEvent).key === 'Escape') { ($('#filter') as HTMLInputElement).value = ''; refresh(); } });
// Resizable side panels (widths remembered): session sidebar on the left, AI panel on the right.
// The terminal refits live while dragging; double-click a handle to reset.
function makeSplitter(split: HTMLElement, panel: HTMLElement, key: string, edge: 'left' | 'right', min: number, def: number) {
  const max = () => window.innerWidth * (edge === 'left' ? 0.6 : 0.7);
  const set = (w: number) => { panel.style.width = Math.round(Math.max(min, Math.min(max(), w))) + 'px'; };
  try { const w = Number(localStorage.getItem(key)); if (w) set(w); } catch { /* storage unavailable */ }
  let raf = 0;
  const refit = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => active?.fit?.fit()); };
  split.addEventListener('pointerdown', e => {
    e.preventDefault();
    split.setPointerCapture(e.pointerId); split.classList.add('drag'); document.body.classList.add('resizing');
    const move = (ev: PointerEvent) => { set(edge === 'left' ? ev.clientX : window.innerWidth - ev.clientX); refit(); };
    const up = () => {
      split.classList.remove('drag'); document.body.classList.remove('resizing');
      split.removeEventListener('pointermove', move); split.removeEventListener('pointerup', up); split.removeEventListener('pointercancel', up);
      try { localStorage.setItem(key, String(panel.offsetWidth)); } catch { /* ignore */ } refit();
    };
    split.addEventListener('pointermove', move); split.addEventListener('pointerup', up); split.addEventListener('pointercancel', up);
  });
  split.addEventListener('dblclick', () => { panel.style.width = def + 'px'; try { localStorage.removeItem(key); } catch { /* ignore */ } refit(); });
}
makeSplitter($('#splitter'), $('#sidebar'), 'termhub.sidebarWidth', 'left', 180, 300);
makeSplitter($('#splitter-ai'), $('#claude'), 'termhub.aiWidth', 'right', 280, 380);
// Hide/show the sessions sidebar (remembered) to give the terminal more room.
const SIDEBAR_HIDDEN = 'termhub.sidebarHidden';
function setSidebar(show: boolean) {
  $('#sidebar').hidden = !show; $('#splitter').hidden = !show;
  const b = $('#btn-sidebar'); b.classList.toggle('on', show); b.setAttribute('aria-pressed', String(show));
  try { localStorage.setItem(SIDEBAR_HIDDEN, show ? '' : '1'); } catch { /* storage unavailable */ }
  requestAnimationFrame(() => active?.fit?.fit());
}
try { if (localStorage.getItem(SIDEBAR_HIDDEN)) setSidebar(false); else $('#btn-sidebar').classList.add('on'); } catch { /* ignore */ }
$('#btn-sidebar').addEventListener('click', () => setSidebar(!!$('#sidebar').hidden));
$('#btn-expand').addEventListener('click', () => setAllFolders(true));
$('#btn-collapse').addEventListener('click', () => setAllFolders(false));
// ---- 📁 Files: SFTP side panel for the active SSH tab, hidden until asked for ----
function refreshFilesBtn() {
  const b = $('#btn-files') as HTMLButtonElement;
  b.disabled = !active?.sftp || !!active.dead;
  b.classList.toggle('on', !!active?.sftpPanel && !active.sftpPanel.hidden);
}
function toggleFiles() {
  const t = active; if (!t?.sftp || !t.conn) return;
  if (t.sftpPanel) t.sftpPanel.hidden = !t.sftpPanel.hidden;
  else {
    const panel = h('div', { class: 'sftp' }); t.sftpPanel = panel; t.pane.prepend(panel);
    makeSftp(t, panel, msg => {
      panel.remove(); t.sftpPanel = undefined; refreshFilesBtn(); t.fit?.fit();
      status(`${t.title}: no file access on this device (SFTP not available: ${msg})`);
    });
  }
  refreshFilesBtn();
  requestAnimationFrame(() => { t.fit?.fit(); if (t.term) api.resize(t.conn!, t.term.cols, t.term.rows); });
}
$('#btn-files').addEventListener('click', toggleFiles);
$('#btn-break').addEventListener('click', () => { if (active?.conn && active.kind === 'serial' && !active.dead) { api.sendBreak(active.conn); status(`${active.title}: BREAK sent`); active.term?.focus(); } });
$('#btn-import').addEventListener('click', async ev => {
  status('Importing from MobaXterm…');
  let r: any;
  try {
    r = ev.shiftKey ? null : await api.importMoba(false); // Shift+click: always choose the file
    if (!r?.file) r = await api.importMoba(true); // not auto-detected: let the user pick MobaXterm.ini
  } catch (e: any) { return status(`Import failed: ${cleanErr(e)}`); }
  if (!r) return status('Import cancelled');
  await refresh();
  const kinds = Object.entries(r.byKind).map(([k, n]) => `${n} ${k}`).join(', ');
  status(`Imported from ${r.file}: ${r.added} new, ${r.updated} updated (${kinds})${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}. Passwords are asked on first connect.`);
});
$('#btn-import-crt').addEventListener('click', async ev => {
  status('Importing from SecureCRT…');
  let r: any;
  try {
    r = ev.shiftKey ? null : await api.importSecureCrt(false); // Shift+click: always choose the folder
    if (!r?.file) r = await api.importSecureCrt(true); // not auto-detected: let the user pick the Sessions folder
  } catch (e: any) { return status(`Import failed: ${cleanErr(e)}`); }
  if (!r) return status('Import cancelled');
  await refresh();
  const kinds = Object.entries(r.byKind).map(([k, n]) => `${n} ${k}`).join(', ');
  status(`Imported from ${r.file}: ${r.added} new, ${r.updated} updated (${kinds || 'none'})${r.skipped.length ? `, ${r.skipped.length} skipped` : ''}. Passwords are asked on first connect.`);
});
$('#multiexec').addEventListener('change', e => {
  const on = (e.target as HTMLInputElement).checked;
  ($('#multiexec').parentElement as HTMLElement).classList.toggle('on', on);
  status(on ? 'Multi-exec ON: keystrokes go to every open terminal tab' : 'Multi-exec off');
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toUpperCase() === 'B') { e.preventDefault(); setSidebar(!!$('#sidebar').hidden); }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toUpperCase() === 'T') { e.preventDefault(); $('#btn-local').click(); }
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toUpperCase() === 'W' && active) { e.preventDefault(); closeTab(active); }
  if (e.ctrlKey && e.key === 'Tab' && tabs.length > 1 && active) { e.preventDefault(); activate(tabs[(tabs.indexOf(active) + (e.shiftKey ? tabs.length - 1 : 1)) % tabs.length]); }
});
refresh();
initClaudePanel();
extras = await initExtras({
  activeConn: () => (active && !active.dead && active.term ? active.conn ?? null : null),
  activeTitle: () => active?.title ?? '',
  allConns: () => tabs.filter(t => t.conn && t.term && !t.dead).map(t => t.conn!),
  multi: () => ($('#multiexec') as HTMLInputElement).checked,
  status,
});
extras.refreshLog();
document.body.dataset.ready = '1'; // toolbar becomes clickable only once every handler is attached

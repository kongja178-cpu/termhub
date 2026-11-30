// Settings dialog, snippets (macros), session-log toggle and terminal keyword highlighting.
import type { Snippet } from '../shared';
const api = (window as any).api;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

// ---- keyword highlighting: colour plain-text runs only, never touch escape sequences ----
let highlightOn = true;
const ESC_SEQ = /(\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Z0-9]|\x1b[=>78DEHMc])/;
const RULES: [RegExp, string][] = [
  [/\b(down|administratively down|err-?disabled|errors?|fail(ed|ure)?|denied|invalid|critical|unreachable|timeout|timed out|refused|notconnect|% ?Invalid input)\b/gi, '\x1b[91m'],
  [/\b(up|connected|established|success(ful)?|enabled|active|reachable|full)\b/gi, '\x1b[92m'],
  [/\b(warn(ing)?|flapping|degraded|half-duplex|err)\b/gi, '\x1b[93m'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g, '\x1b[96m'],
];
export function highlight(data: string): string {
  if (!highlightOn || data.length > 64 * 1024) return data;
  return data.split(ESC_SEQ).map(part => {
    if (!part || part.charCodeAt(0) === 0x1b) return part;
    let out = part;
    for (const [re, color] of RULES) out = out.replace(re, m => `${color}${m}\x1b[39m`);
    return out;
  }).join('');
}

interface Hooks { activeConn(): string | null; activeTitle(): string; allConns(): string[]; multi(): boolean; status(t: string): void }

export async function initExtras(h: Hooks) {
  let settings = await api.settings();
  highlightOn = settings.highlight;

  // ---- settings dialog ----
  const dlg = $<HTMLDialogElement>('#dlg-settings');
  $('#btn-settings').addEventListener('click', async () => {
    settings = await api.settings();
    ($('#set-autolog') as HTMLInputElement).checked = settings.autoLog;
    ($('#set-logdir') as HTMLInputElement).value = settings.logDir;
    ($('#set-highlight') as HTMLInputElement).checked = settings.highlight;
    $('#set-data').textContent = `${settings.portable ? 'Portable mode — ' : ''}Data folder: ${settings.dataDir}`;
    await renderCreds();
    dlg.returnValue = ''; dlg.showModal();
  });

  // ---- shared credentials (set/replace password, rename username, delete) ----
  async function renderCreds() {
    const list = await api.creds();
    $('#cred-list').innerHTML = list.length ? list.map((c: any) =>
      `<li data-id="${esc(c.id)}"><span class="cn">${esc(c.name)}</span><span class="cu">${esc(c.username || '(no username)')} · ${c.sessions} session(s)</span>` +
      `<span class="${c.hasPassword ? 'ok' : 'no'}">${c.hasPassword ? '✔ password saved' : 'no password yet'}</span>` +
      `<button type="button" data-a="user">User</button><button type="button" data-a="pw">${c.hasPassword ? 'Change' : 'Set'} password</button><button type="button" data-a="del">🗑</button></li>`).join('')
      : '<li class="hint">No saved credentials. Imported MobaXterm credentials appear here.</li>';
  }
  $('#cred-list').addEventListener('click', async e => {
    const b = (e.target as HTMLElement).closest('button'); const li = b?.closest('li');
    if (!b || !li || !b.dataset.a) return; // e.g. the inline editor's own Save button
    const id = li.getAttribute('data-id')!;
    const c = (await api.creds()).find((x: any) => x.id === id); if (!c) return;
    const box = $('#cred-edit') as HTMLDivElement | null; box?.remove();
    if (b.dataset.a === 'del') {
      // two-step delete: deleting unlinks the credential from every session that uses it
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `Delete? (${c.sessions} session(s))`; return; }
      await api.deleteCred(id); h.status(`Credential "${c.name}" deleted`); return renderCreds();
    }
    // inline editor (Electron has no window.prompt)
    const pw = b.dataset.a === 'pw';
    const row = document.createElement('div'); row.id = 'cred-edit'; row.className = 'row';
    row.innerHTML = `<input type="${pw ? 'password' : 'text'}" placeholder="${pw ? 'New password' : 'Username'}" value="${pw ? '' : esc(c.username || '')}"><button type="button">Save</button>`;
    b.closest('li')!.after(row);
    const inp = row.querySelector('input')!; inp.focus();
    // Enter saves this credential instead of submitting (and closing) the whole settings dialog
    inp.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); row.querySelector('button')!.click(); } });
    row.querySelector('button')!.addEventListener('click', async () => {
      if (!inp.value) return;
      await api.saveCred({ id, name: c.name, ...(pw ? { password: inp.value } : { username: inp.value }) });
      row.remove(); h.status(`Credential "${c.name}" updated`); renderCreds();
    });
  });
  $('#set-pickdir').addEventListener('click', async () => { const d = await api.pickLogDir(); if (d) ($('#set-logdir') as HTMLInputElement).value = d; });
  dlg.addEventListener('close', async () => {
    if (dlg.returnValue !== 'save') return;
    settings = await api.setSettings({ autoLog: ($('#set-autolog') as HTMLInputElement).checked, logDir: ($('#set-logdir') as HTMLInputElement).value, highlight: ($('#set-highlight') as HTMLInputElement).checked });
    highlightOn = settings.highlight; h.status('Settings saved');
  });

  // ---- log toggle for the active tab ----
  const logBtn = $<HTMLButtonElement>('#btn-log');
  const showLog = (on: boolean, file?: string | null) => { logBtn.classList.toggle('on', on); logBtn.textContent = on ? '⏺ Logging' : '⏺ Log'; logBtn.title = on && file ? `Logging to ${file} (click to stop)` : 'Record this tab to a log file'; };
  const refreshLog = async () => {
    const id = h.activeConn(); logBtn.disabled = !id;
    if (!id) return showLog(false);
    const st = await api.logState(id); showLog(st.on, st.file);
  };
  logBtn.addEventListener('click', async () => {
    const id = h.activeConn(); if (!id) return;
    const st = await api.logState(id);
    const r = await api.setLog(id, !st.on); showLog(r.on, r.file);
    h.status(r.on ? `${h.activeTitle()}: logging to ${r.file}` : `${h.activeTitle()}: logging stopped`);
  });

  // ---- snippets ----
  const menu = $('#snip-menu'), sdlg = $<HTMLDialogElement>('#dlg-snip');
  // Enter in the snippet name saves the snippet instead of closing the dialog
  $('#snip-name').addEventListener('keydown', ev => { if ((ev as KeyboardEvent).key === 'Enter') { ev.preventDefault(); $('#snip-add').click(); } });
  const save = async (snippets: Snippet[]) => { settings = await api.setSettings({ snippets }); renderMenu(); renderList(); };
  const run = async (s: Snippet) => {
    menu.hidden = true;
    const targets = h.multi() ? h.allConns() : [h.activeConn()].filter(Boolean) as string[];
    if (!targets.length) return h.status('Open a terminal tab first');
    const lines = s.text.replace(/\r\n/g, '\n').split('\n');
    for (const [i, line] of lines.entries()) {
      for (const id of targets) api.write(id, line + '\r');
      if (i < lines.length - 1) await new Promise(r => setTimeout(r, 350)); // let the device print its prompt
    }
    h.status(`Snippet "${s.name}" sent to ${targets.length} tab(s)`);
  };
  function renderMenu() {
    const items: (HTMLElement | string)[] = settings.snippets.length
      ? settings.snippets.map((s: Snippet) => { const b = document.createElement('button'); b.textContent = s.name; b.title = s.text; b.addEventListener('click', () => run(s)); return b; })
      : [Object.assign(document.createElement('div'), { className: 'empty', textContent: 'No snippets yet' })];
    const manage = document.createElement('button'); manage.textContent = '✎ Manage snippets…';
    manage.addEventListener('click', () => {
      menu.hidden = true; editingId = null; ($('#snip-name') as HTMLInputElement).value = ''; ($('#snip-text') as HTMLTextAreaElement).value = '';
      renderList(); sdlg.returnValue = ''; sdlg.showModal();
    });
    menu.replaceChildren(...items, document.createElement('hr'), manage);
  }
  let editingId: string | null = null;
  function renderList() {
    $('#snip-list').innerHTML = settings.snippets.map((s: Snippet) => `<li data-id="${esc(s.id)}"><span title="${esc(s.text)}">${esc(s.name)}</span><button type="button" data-a="edit">✎</button><button type="button" data-a="del">🗑</button></li>`).join('');
  }
  $('#snip-list').addEventListener('click', async e => {
    const b = (e.target as HTMLElement).closest('button'); if (!b) return;
    const id = b.closest('li')!.getAttribute('data-id')!; const s = settings.snippets.find((x: Snippet) => x.id === id);
    if (b.dataset.a === 'del') { if (editingId === id) editingId = null; await save(settings.snippets.filter((x: Snippet) => x.id !== id)); }
    else if (s) { editingId = id; ($('#snip-name') as HTMLInputElement).value = s.name; ($('#snip-text') as HTMLTextAreaElement).value = s.text; }
  });
  $('#snip-add').addEventListener('click', async () => {
    const name = ($('#snip-name') as HTMLInputElement).value.trim(), text = ($('#snip-text') as HTMLTextAreaElement).value.replace(/\s+$/, '');
    if (!name || !text) return;
    const list = editingId ? settings.snippets.map((x: Snippet) => (x.id === editingId ? { ...x, name, text } : x)) : [...settings.snippets, { id: crypto.randomUUID(), name, text }];
    editingId = null; ($('#snip-name') as HTMLInputElement).value = ''; ($('#snip-text') as HTMLTextAreaElement).value = '';
    await save(list);
  });
  $('#btn-snip').addEventListener('click', e => { e.stopPropagation(); menu.hidden = !menu.hidden; });
  document.addEventListener('click', e => { if (!menu.contains(e.target as Node)) menu.hidden = true; });
  renderMenu();

  return { refreshLog, showLog };
}

// Claude assistant side panel (renderer). The agent loop itself runs in the main process.
import { AI_PRESETS } from '../shared';
const api = (window as any).api;
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
// Minimal, safe markdown: escape everything first, then add code blocks, inline code and bold.
const md = (s: string) => esc(s)
  .replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code) => `<pre>${code.replace(/\n$/, '')}</pre>`)
  .replace(/`([^`\n]+)`/g, '<code>$1</code>')
  .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>');

const ICON: Record<string, string> = { running: '⏳', ok: '✔', fail: '✖', wait: '✋' };
const brief = (name: string, input: any) =>
  name === 'run_command' ? input.command
  : name === 'send_config_lines' ? `${input.lines.length} line(s): ${input.lines[0]}${input.lines.length > 1 ? ' …' : ''}`
  : name === 'open_session' ? (input.name || input.session?.name || input.session?.serialPath || input.sessionId || '')
  : name === 'list_sessions' ? (input.query || input.kind || 'all')
  : name === 'send_input' ? JSON.stringify(input.data)
  : input.path || '';

export function initClaudePanel() {
  const panel = $('#claude'), log = $('#cl-log'), input = $<HTMLTextAreaElement>('#cl-input');
  const sendBtn = $<HTMLButtonElement>('#cl-send'), stopBtn = $<HTMLButtonElement>('#cl-stop'), st = $('#cl-status');
  const settings = $<HTMLFormElement>('#cl-settings');
  let busy = false; let aiMsg: HTMLElement | null = null; let aiText = '';
  const tools = new Map<string, HTMLDetailsElement>();

  const scroll = () => { log.scrollTop = log.scrollHeight; };
  const add = (el: HTMLElement) => { log.querySelector('.cl-empty')?.remove(); log.append(el); scroll(); return el; };
  const div = (cls: string, html: string) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; return d; };
  const setBusy = (b: boolean, text = '') => { busy = b; sendBtn.hidden = b; stopBtn.hidden = !b; st.textContent = text; };

  const toggle = (show: boolean = panel.hidden === true) => {
    panel.hidden = !show; $('#splitter-ai').hidden = !show; $('#btn-claude').classList.toggle('on', show);
    window.dispatchEvent(new Event('resize')); // let terminals refit
    if (show) { refreshConfig(); input.focus(); }
  };
  let aiName = 'Claude';
  const providerSel = $<HTMLSelectElement>('#cl-provider');
  providerSel.replaceChildren(...[{ id: 'anthropic', label: 'Claude (Anthropic)' }, ...AI_PRESETS].map(p => Object.assign(document.createElement('option'), { value: p.id, textContent: p.label })));
  const shortName = (id: string) => (id === 'anthropic' ? 'Claude' : (AI_PRESETS.find(x => x.id === id)?.label ?? id).replace(/\s*\(.*\)$/, ''));
  const setErr = (t = '') => { const e = $('#cl-seterr'); e.textContent = t; e.hidden = !t; };
  // Show the fields for one provider (effort is Claude-only; model + base URL for every other provider).
  const showProvider = (id: string, c: any) => {
    const preset = AI_PRESETS.find(x => x.id === id);
    settings.querySelectorAll<HTMLElement>('[data-p]').forEach(el => (el.hidden = el.dataset.p !== (preset ? 'compat' : 'anthropic')));
    $('#cl-keylabel').textContent = preset ? `${shortName(id)} API key${preset.keyOptional ? ' (optional)' : ''}` : 'Anthropic API key';
    if (!preset) { $('#cl-keyhint').textContent = 'Get a key at console.anthropic.com → API Keys. Usage is billed to that account.'; return; }
    $('#cl-models').replaceChildren(...preset.models.map(m => Object.assign(document.createElement('option'), { value: m })));
    ($('#cl-model') as HTMLInputElement).value = c.model || '';
    const url = $<HTMLInputElement>('#cl-baseurl'); url.value = c.baseUrl || ''; url.readOnly = !preset.editableUrl;
    const where = preset.local ? 'This model runs on your own PC or LAN, so device output stays on your network.'
      : `Device output you share is sent to ${shortName(id)}; check your company's data policy first. Passwords and keys in output are redacted.`;
    $('#cl-keyhint').textContent = [preset.keyHelp ? `Get a key at ${preset.keyHelp}.` : '', preset.note || '', where,
      'The model must support tool (function) calling.'].filter(Boolean).join(' ');
  };
  async function refreshConfig() {
    const c = await api.assistant.config();
    aiName = shortName(c.provider);
    providerSel.value = c.provider;
    ($('#cl-effort') as HTMLSelectElement).value = c.effort;
    ($('#cl-confirm') as HTMLInputElement).checked = c.confirmChanges;
    $('#cl-title').textContent = `✦ ${aiName}`;
    input.placeholder = `Ask ${aiName}… (Enter to send, Shift+Enter for new line)`;
    const optional = AI_PRESETS.find(x => x.id === c.provider)?.keyOptional;
    $('#cl-keystate').textContent = `${c.hasKey ? '✔ key saved' : optional ? 'No key (optional)' : 'No key saved'} · ${c.model || 'no model chosen'}`;
    showProvider(c.provider, c);
    const ready = (c.hasKey || optional) && c.model;
    if (!ready && settings.hidden && !log.querySelector('.msg')) settings.hidden = false;
    return c;
  }
  // switching provider applies immediately (starts a new conversation) so the key field targets the right account
  $('#cl-provider').addEventListener('change', async () => {
    if (busy) return refreshConfig();
    setErr(); ($('#cl-key') as HTMLInputElement).value = '';
    await api.assistant.setConfig({ provider: providerSel.value });
    tools.clear(); aiMsg = null;
    await refreshConfig();
    log.replaceChildren(div('cl-empty', `Now using ${aiName}. New conversation started.`));
  });

  $('#btn-claude').addEventListener('click', () => toggle());
  $('#cl-close').addEventListener('click', () => toggle(false));
  $('#cl-gear').addEventListener('click', () => { settings.hidden = !settings.hidden; if (!settings.hidden) refreshConfig(); });
  document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') { e.preventDefault(); toggle(); } });
  settings.addEventListener('submit', async e => {
    e.preventDefault();
    const key = ($('#cl-key') as HTMLInputElement).value;
    const compat = providerSel.value !== 'anthropic';
    try {
      await api.assistant.setConfig({ apiKey: key || undefined, effort: ($('#cl-effort') as HTMLSelectElement).value, confirmChanges: ($('#cl-confirm') as HTMLInputElement).checked,
        ...(compat ? { model: ($('#cl-model') as HTMLInputElement).value, ...(($('#cl-baseurl') as HTMLInputElement).readOnly ? {} : { baseUrl: ($('#cl-baseurl') as HTMLInputElement).value }) } : {}) });
    } catch (err: any) { setErr(String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return; }
    setErr(); ($('#cl-key') as HTMLInputElement).value = '';
    const c = await refreshConfig();
    if ((c.hasKey || AI_PRESETS.find(x => x.id === c.provider)?.keyOptional) && c.model) settings.hidden = true;
  });
  $('#cl-clearkey').addEventListener('click', async () => { await api.assistant.setConfig({ clearKey: true }); refreshConfig(); });
  $('#cl-new').addEventListener('click', () => {
    if (busy) return; api.assistant.reset(); tools.clear(); aiMsg = null;
    log.replaceChildren(div('cl-empty', `New conversation. Ask ${aiName} to work in TermHub.`));
  });

  const send = async () => {
    const text = input.value.trim(); if (!text || busy) return;
    input.value = ''; aiMsg = null; aiText = '';
    add(div('msg user', esc(text)));
    setBusy(true, `${aiName} is working…`);
    if (!(await api.assistant.send(text))) setBusy(false);
  };
  $('#cl-form').addEventListener('submit', e => { e.preventDefault(); send(); });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
  stopBtn.addEventListener('click', () => { api.assistant.stop(); st.textContent = 'Stopping…'; });

  api.assistant.onEvent((ev: any) => {
    switch (ev.type) {
      case 'text':
        if (!aiMsg) { aiMsg = add(div('msg ai', '')); aiText = ''; }
        aiText += ev.delta; aiMsg.innerHTML = md(aiText); scroll(); break;
      case 'tool': {
        aiMsg = null; // text after a tool call starts a new bubble
        const d = document.createElement('details'); d.className = 'tool';
        d.innerHTML = `<summary><span class="ts">${ICON.running}</span><span class="tn">${esc(ev.name)}</span><span class="ta">${esc(brief(ev.name, ev.input))}</span></summary><pre>${esc(JSON.stringify(ev.input, null, 2))}</pre>`;
        tools.set(ev.id, d); add(d); st.textContent = `Running ${ev.name}…`; break;
      }
      case 'approval': {
        tools.get(ev.id)!.querySelector('.ts')!.textContent = ICON.wait;
        const box = div('approve', `<b>${aiName} wants to make a change</b><pre>${esc(ev.summary)}</pre><div class="row end"><button class="no">Deny</button><button class="ok">Allow</button></div>`);
        const decide = (ok: boolean) => { api.assistant.approve(ev.id, ok); box.classList.add('done'); box.querySelectorAll('button').forEach(b => ((b as HTMLButtonElement).disabled = true));
          box.querySelector('b')!.textContent = ok ? 'Allowed' : 'Denied'; st.textContent = `${aiName} is working…`; };
        box.querySelector('.ok')!.addEventListener('click', () => decide(true));
        box.querySelector('.no')!.addEventListener('click', () => decide(false));
        add(box); st.textContent = 'Waiting for your approval'; break;
      }
      case 'tool-result': {
        const d = tools.get(ev.id); if (!d) break;
        d.querySelector('.ts')!.textContent = ev.ok ? ICON.ok : ICON.fail;
        d.insertAdjacentHTML('beforeend', `<pre>${esc(ev.output)}</pre>`);
        st.textContent = `${aiName} is working…`; break;
      }
      case 'notice': add(div('msg note', esc(ev.text))); break;
      case 'error': add(div('msg err', esc(ev.text))); if (/API key/i.test(ev.text)) settings.hidden = false; break;
      case 'done':
        setBusy(false, ev.aborted ? 'Stopped' : ''); aiMsg = null;
        log.querySelectorAll('.approve:not(.done)').forEach(b => { b.classList.add('done'); b.querySelectorAll('button').forEach(x => ((x as HTMLButtonElement).disabled = true)); b.querySelector('b')!.textContent = 'Not applied (stopped)'; });
        break;
    }
  });
}

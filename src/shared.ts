export type Kind = 'ssh' | 'local' | 'telnet' | 'serial' | 'rdp' | 'vnc';
export interface Session {
  id: string; name: string; folder: string; kind: Kind;
  host?: string; port?: number; username?: string;
  password?: string;            // plaintext only in memory/IPC; stored encrypted
  privateKeyPath?: string; passphrase?: string;
  serialPath?: string; baudRate?: number;
  dataBits?: 5 | 6 | 7 | 8; stopBits?: 1 | 2; parity?: 'none' | 'even' | 'odd' | 'mark' | 'space';
  flowControl?: 'none' | 'rtscts' | 'xonxoff';
  shell?: string;
  importedFrom?: string;
  jumpSessionId?: string;       // SSH: connect through this saved SSH session (bastion)
  tunnels?: string;             // SSH: local forwards "8080:10.0.0.5:80, 3390:host:3389"
  logToFile?: boolean;          // always log this session to a file
  credentialId?: string;        // use a shared credential (username + password) instead of per-session ones
}
export interface Credential { id: string; name: string; username?: string; password?: string; importedFrom?: string }
export interface Snippet { id: string; name: string; text: string }
export interface Settings { autoLog: boolean; logDir: string; highlight: boolean; snippets: Snippet[] }
export interface OpenResult { connId: string; sftp: boolean; info?: string; wsUrl?: string; vncPassword?: string; logFile?: string }
export interface FileEntry { name: string; dir: boolean; size: number; mtime: number }

// ---- AI providers for the assistant panel ----
// Anthropic uses its own API; every other entry speaks the OpenAI-compatible /chat/completions API with tool calling,
// so any model behind such an endpoint works. Model lists are suggestions only: any model id can be typed.
export interface AiPreset { id: string; label: string; baseUrl: string; models: string[]; keyHelp?: string; local?: boolean; editableUrl?: boolean; keyOptional?: boolean; note?: string }
export const AI_PRESETS: AiPreset[] = [
  { id: 'openai', label: 'OpenAI (ChatGPT)', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4o'], keyHelp: 'platform.openai.com → API keys' },
  { id: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', models: ['gemini-2.5-pro', 'gemini-2.5-flash'], keyHelp: 'aistudio.google.com → Get API key' },
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'], keyHelp: 'platform.deepseek.com → API Keys',
    note: "DeepSeek stores data on servers in China (per its privacy policy), so check your company's data policy first." },
  { id: 'openrouter', label: 'OpenRouter (hundreds of models)', baseUrl: 'https://openrouter.ai/api/v1', models: ['openrouter/auto', 'openai/gpt-5', 'google/gemini-2.5-pro', 'meta-llama/llama-3.3-70b-instruct', 'qwen/qwen-2.5-72b-instruct'], keyHelp: 'openrouter.ai → Keys' },
  { id: 'groq', label: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'], keyHelp: 'console.groq.com → API Keys' },
  { id: 'mistral', label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', models: ['mistral-large-latest', 'mistral-medium-latest'], keyHelp: 'console.mistral.ai → API Keys' },
  { id: 'xai', label: 'xAI Grok', baseUrl: 'https://api.x.ai/v1', models: ['grok-4', 'grok-3-mini'], keyHelp: 'console.x.ai → API Keys' },
  { id: 'ollama', label: 'Ollama (local, offline)', baseUrl: 'http://localhost:11434/v1', models: ['llama3.1', 'qwen2.5', 'mistral-nemo'], local: true, editableUrl: true, keyOptional: true },
  { id: 'lmstudio', label: 'LM Studio (local, offline)', baseUrl: 'http://localhost:1234/v1', models: [], local: true, editableUrl: true, keyOptional: true },
  { id: 'custom', label: 'Custom (any OpenAI-compatible API)', baseUrl: '', models: [], editableUrl: true, keyOptional: true },
];
// https everywhere; plain http only to this PC or a private LAN address (e.g. Ollama on another machine).
export function checkAiBaseUrl(raw: string): string {
  let u: URL; try { u = new URL(raw.trim()); } catch { throw new Error('Base URL is not a valid URL'); }
  const h = u.hostname.replace(/^\[|\]$/g, '');
  const local = h === 'localhost' || h === '::1' || /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) throw new Error('Base URL must use https:// (plain http is allowed only for this PC or a private LAN address)');
  if (u.username || u.password) throw new Error('Do not put credentials in the base URL; use the API key field');
  return u.toString().replace(/\/+$/, '');
}

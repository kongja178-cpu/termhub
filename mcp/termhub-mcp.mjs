#!/usr/bin/env node
// MCP stdio server that lets an AI agent drive a running TermHub window.
// It talks to TermHub's localhost control API using the token in <userData>/control.json.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const controlFile = () => process.env.TERMHUB_CONTROL_FILE || join(
  process.platform === 'win32' ? (process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'))
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : (process.env.XDG_CONFIG_HOME || join(homedir(), '.config')),
  'termhub', 'control.json');

async function rpc(method, params = {}) {
  let cfg;
  try { cfg = JSON.parse(readFileSync(controlFile(), 'utf8')); }
  catch { throw new Error(`TermHub is not running (no ${controlFile()}). Start the TermHub app first.`); }
  let res;
  try {
    res = await fetch(`http://127.0.0.1:${cfg.port}/rpc`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify({ method, params }),
    });
  } catch { throw new Error('Cannot reach TermHub control API. Is the app still running?'); }
  const j = await res.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}

const server = new McpServer({ name: 'termhub', version: '0.1.0' });
const tool = (name, description, shape, readOnly = false) =>
  server.registerTool(name, { description, inputSchema: shape, annotations: { readOnlyHint: readOnly } }, async args => {
    try {
      const r = await rpc(name, args);
      return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r, null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] };
    }
  });

const connId = z.string().describe('Connection id returned by open_session or list_connections');

tool('list_sessions', 'List saved TermHub sessions (SSH, telnet, serial, local, RDP, VNC). Credentials are never returned.', {}, true);
tool('list_connections', 'List connections currently open in TermHub, including tabs the user opened, with their output cursor.', {}, true);
tool('open_session',
  'Open a saved session by id or name (it appears as a new tab in the TermHub window so the user can watch). ' +
  'Alternatively pass an ad-hoc `session` object. Returns connId and the login banner.',
  {
    sessionId: z.string().optional(), name: z.string().optional().describe('Session name, case-insensitive'),
    session: z.object({
      kind: z.enum(['ssh', 'telnet', 'serial', 'local', 'rdp', 'vnc']), name: z.string(),
      host: z.string().optional(), port: z.number().optional(), username: z.string().optional(),
      password: z.string().optional(), privateKeyPath: z.string().optional(),
      serialPath: z.string().optional().describe('e.g. COM6'), baudRate: z.number().optional().describe('Cisco console default 9600'),
      dataBits: z.union([z.literal(5), z.literal(6), z.literal(7), z.literal(8)]).optional(), stopBits: z.union([z.literal(1), z.literal(2)]).optional(),
      parity: z.enum(['none', 'even', 'odd', 'mark', 'space']).optional(), flowControl: z.enum(['none', 'rtscts', 'xonxoff']).optional(),
      shell: z.string().optional(),
    }).optional().describe('Ad-hoc session (not saved). For a console cable: {kind:"serial", name:"Console", serialPath:"COM6", baudRate:9600}'),
  });
tool('run_command',
  'Run a command and return its output plus the final prompt line. ' +
  'SSH to a Linux/Unix host: uses a separate exec channel (exact stdout, stderr, exit code). ' +
  'Serial console / telnet / SSH with interactive=true (Cisco IOS, NX-OS, other network gear): types into the session, auto-answers " --More-- " paging, ' +
  'and returns when the device prompt (">", "#", "[confirm]", "Password:", "rommon 1 >" ...) appears. Use interactive=true for SSH sessions to network devices. ' +
  'If `prompt` ends with [confirm] or [yes/no], answer with send_input.',
  { connId, command: z.string(), timeoutMs: z.number().optional().describe('Default 30000; raise for long commands like "show tech" or "copy"'),
    until: z.string().optional().describe('Custom regex for the final line'), interactive: z.boolean().optional().describe('SSH only: type into the interactive shell instead of an exec channel (required for most network devices)') });
tool('send_config_lines',
  'Apply configuration to a Cisco-style device on an open serial/telnet/SSH(interactive) connection: enters "configure terminal", sends each line waiting for the prompt, then "end". ' +
  'Stops at the first line the device rejects (% Invalid input / Incomplete / Ambiguous) and returns the failing line. Does NOT save; run "copy running-config startup-config" or "write memory" separately when the user wants it saved.',
  { connId, lines: z.array(z.string()).describe('Config lines without "configure terminal"/"end"'), enterConfig: z.boolean().optional().describe('Default true; false if already in config mode'),
    timeoutMsPerLine: z.number().optional() });
tool('list_serial_ports', 'List serial/COM ports on this computer (USB console cables show manufacturer, e.g. FTDI, Prolific, CH340, Silicon Labs).', {}, true);
tool('send_break', 'Send a serial BREAK signal (e.g. to enter ROMMON during Cisco password recovery). Serial connections only.', { connId, ms: z.number().optional().describe('Break duration, default 600 ms') });
tool('import_mobaxterm', 'Import saved sessions from MobaXterm (auto-detects MobaXterm.ini, or pass its path). Passwords are not imported. Safe to re-run; existing sessions are updated, not duplicated.',
  { file: z.string().optional() });
tool('send_input',
  'Type raw keystrokes into the interactive terminal (e.g. answer a prompt, "q", or "\\x03" for Ctrl-C; use "\\r" for Enter). Returns output that follows.',
  { connId, data: z.string(), waitMs: z.number().optional() });
tool('read_output', 'Read terminal output (ANSI stripped). Pass `since` = a previous cursor to get only new output, otherwise the last `tailChars` (default 4000).',
  { connId, since: z.number().optional(), tailChars: z.number().optional() }, true);
tool('close_connection', 'Close a connection/tab.', { connId });
tool('sftp_list', 'List a remote directory over SFTP (SSH connections only).', { connId, path: z.string().optional() }, true);
tool('sftp_read_file', 'Read a remote text file over SFTP.', { connId, path: z.string(), maxBytes: z.number().optional() }, true);
tool('sftp_write_file', 'Write (overwrite) a remote text file over SFTP.', { connId, path: z.string(), content: z.string() });
tool('sftp_upload', 'Upload a local file to the remote host.', { connId, localPath: z.string(), remotePath: z.string() });
tool('sftp_download', 'Download a remote file to a local path.', { connId, remotePath: z.string(), localPath: z.string() });

await server.connect(new StdioServerTransport());

# TermHub

A tabbed terminal for Windows in the style of MobaXterm. It supports SSH, SFTP, local shells, Telnet, serial consoles, RDP and VNC. An AI agent can drive it over MCP.

![TermHub main window: folder tree of saved sessions and a Cisco console with highlighted show ip interface brief](docs/screenshots/overview.png)

## Download (Windows)
**Easy download:** see the [`download/`](download/) folder for direct links and checksums.
The `.exe` files are **Windows-only** (Windows 10/11, 64-bit). For macOS see the next section.
Get **TermHub-Setup-0.1.5.exe** (installer) or **TermHub-0.1.5-portable.exe** plus `SHA256SUMS-0.1.5.txt` from the [latest Release](../../releases/latest).
Verify before running: `certutil -hashfile TermHub-Setup-0.1.5.exe SHA256` must match `SHA256SUMS-0.1.5.txt`.
The exe is **not code-signed**, so SmartScreen may warn: *More info -> Run anyway*.
This repository is published **read-only**: source is for reading and auditing; issues and pull requests are not accepted. Security reports: see `SECURITY.md`.

## Install on macOS (Apple Silicon and Intel)
Build on a Mac (needs Node.js 24+ and Xcode command line tools: `xcode-select --install`):
```
git clone https://github.com/kongja178-cpu/termhub.git && cd termhub
npm ci
npm run dist:mac   # release/TermHub-<version>-mac-arm64.dmg and -x64.dmg (+ .zip)
```
Or run without packaging: `npm start`. Alternatively, run the **Build macOS** GitHub Actions workflow and download the `TermHub-macOS` artifact.
The app is **not code-signed or notarized**. After copying it to Applications, run `xattr -dr com.apple.quarantine /Applications/TermHub.app` (or right-click -> Open) the first time. Passwords are encrypted with the macOS Keychain via Electron `safeStorage`. Shortcuts accept `Cmd` as well as `Ctrl`. RDP launch (mstsc) and MobaXterm registry import are Windows-only; use SSH/VNC/local shell on macOS. Local shell defaults to `$SHELL`.

## Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- Committers and reviewers: [kongja178-cpu](https://github.com/kongja178-cpu)
- Approvers: [kongja178-cpu](https://github.com/kongja178-cpu)
- Only binaries built by GitHub Actions from this repository are signed, and every release needs manual approval.
- Privacy policy: see [PRIVACY.md](PRIVACY.md). This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

## Screenshots

**AI assistant (any model: Claude, OpenAI, Gemini, DeepSeek, local Ollama, …).** It finds the device, opens it in a 🤖 tab you can watch, runs show commands, and asks before any config change.

![AI panel asking for approval before applying config lines](docs/screenshots/ai-assistant.png)

![AI panel after the change was allowed and applied](docs/screenshots/ai-assistant-done.png)

**Snippets.** Saved command sets, typed into the active tab or every tab with Multi-exec.

![Snippets menu](docs/screenshots/snippets.png)

**New session.** SSH, Telnet, serial, local shell, RDP and VNC. Serial defaults to 9600 8N1 for Cisco consoles.

![New session dialog with serial console settings](docs/screenshots/session-dialog.png)

**Settings.** Session logging, keyword highlighting, and shared credentials (passwords stored encrypted).

![Settings dialog with saved credentials](docs/screenshots/settings.png)

### Reconnect after a timeout

When a session drops (idle timeout, network loss, failed login), its tab turns red and shows a **↻ Reconnect** button. One click reopens the same session in the same tab; saved logins are reused and a missing password is asked again.

![Disconnected tab with the Reconnect button](docs/screenshots/reconnect.png)

### Hide the sessions panel

**☰ Sessions** in the toolbar (or `Ctrl+Shift+B`) hides the session list so the terminal gets the full width. The choice is remembered.

![Terminal with the sessions panel hidden](docs/screenshots/sidebar-hidden.png)

### gcloud SSH inside the tab (Windows)

On Windows, `gcloud compute ssh` always opens its bundled PuTTY in a separate window, whatever is on PATH. In a TermHub **PowerShell** local shell, `gcloud` is wrapped so `compute ssh` runs the Windows OpenSSH client inside the tab instead:

```powershell
gcloud compute ssh [user@]my-vm --zone my-zone [--project my-project] [--tunnel-through-iap] [--internal-ip] [--command "uptime"]
```

- Every other gcloud command runs unchanged. An unsupported `compute ssh` option falls back to the real gcloud (PuTTY) with a notice.
- It uses `~/.ssh/google_compute_engine` and does not push keys to VM metadata. Run the real `gcloud compute ssh` once for a new VM or project so the key is authorised.
- The default user is your Windows username; use `user@my-vm` if the VM expects another.
- Needs the Windows OpenSSH Client feature. Only PowerShell tabs are wrapped (not `cmd` or `wsl.exe`).

The screenshots use demo data. Regenerate them with `node qa/readme-shots.mjs` while `npm run qa:servers` is running.

## Install (Windows)

Download from the release folder and pick one:

| File | What it is |
|---|---|
| `TermHub-Setup-<version>.exe` | Installer. Installs for your user only (no admin needed), adds a Start menu and desktop shortcut, and can be uninstalled from Windows Settings. |
| `TermHub-<version>-portable.exe` | Single file, no install. Double-click to run (first start takes a few seconds while it unpacks). |

Your sessions, credentials and settings live in `%APPDATA%\termhub`, so the installer, the portable exe and the developer build all share them. Put an empty file named `portable` next to the exe to keep all data in a `data` folder beside it instead (USB stick).

The exe is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC" the first time: click **More info → Run anyway**. Only do that for a file you built yourself or got from your own team.

## Build from source

```bash
npm install
npm start        # run the developer build
npm run dist     # build release/TermHub-Setup-<version>.exe and release/TermHub-<version>-portable.exe
```

`npm start` clears `ELECTRON_RUN_AS_NODE`, so it also works from a VS Code terminal. `npm run icon` regenerates `build/icon.png` from `build/icon.svg`.

## Features

| Area | Details |
|---|---|
| SSH | Password, private key or keyboard-interactive login. Terminal type is xterm-256color, with 15 s keepalives. Legacy algorithms (DH group1/group14-sha1, ssh-rsa, CBC ciphers) are offered as fallbacks, so older Cisco IOS devices connect. |
| SFTP | Click **📁 Files** to open a side panel next to an SSH terminal: browse, upload, download, create folders and delete. Hidden by default; on devices without SFTP (e.g. Cisco) it closes itself with a short message. |
| Serial console | COM port with baud rate, data bits, parity, stop bits and flow control. The default is 9600 8N1 for Cisco. The **⏸ BREAK** button enters ROMMON for password recovery. |
| Telnet | Handles option negotiation (IAC). |
| Local shell | PowerShell, cmd or `wsl.exe -d <distro>`, running through ConPTY. Windows PowerShell tabs get a `gcloud` function: `gcloud compute ssh [user@]<vm> [--zone Z] [--project P] [--tunnel-through-iap] [--internal-ip] [--command C]` runs OpenSSH inside the tab instead of gcloud's PuTTY window. Other gcloud commands and unsupported options go to the real gcloud. It uses `~/.ssh/google_compute_engine` and does not push keys to VM metadata, so run the real `gcloud compute ssh` once first. |
| RDP | Opens Windows `mstsc`. |
| VNC | Runs in the app using noVNC through a local WebSocket bridge. |
| Multi-exec | Typed input goes to every open terminal tab. |
| Sessions | Organized in folders with a filter box. Passwords are encrypted with Windows DPAPI through Electron `safeStorage`. |
| Ergonomics | Copy on select. Right-click pastes. `Ctrl+Shift+T` opens a local shell, `Ctrl+Shift+W` closes the tab, `Ctrl+Tab` switches tabs. |

## Productivity features

| Feature | How to use it |
|---|---|
| **Session logging** | Click **⏺ Log** to record the current tab. Tick *Always log this session* in a session's settings, or turn on auto-log for all sessions in ⚙. Files are plain text named `<session>_YYYYMMDD_HHMMSS.log`, saved in `Documents\TermHub\logs` by default. |
| **Jump host** | In an SSH session's settings, choose another saved SSH session under *Jump host (bastion)*. |
| **Port forwards** | In an SSH session's settings, list them under *Port forwards*, e.g. `8080:10.0.0.5:80, 3390:srv:3389`. They are active while the tab is open and appear in the status bar and tab tooltip. |
| **Snippets** | **⚡ Snippets** → *Manage* saves commands. A multi-line snippet sends one line at a time. With Multi-exec on, it goes to every tab. |
| **Keyword highlighting** | *down*, *error* and *invalid* show in red; *up* and *connected* in green; IP addresses in cyan. Turn it off in ⚙. |
| **Portable mode** | Create an empty file named `portable` in the TermHub folder. Sessions, settings and logs are then kept in `.\data`, so the whole folder can live on a USB stick. |

See [docs/COMPARISON.md](docs/COMPARISON.md) for a feature-by-feature comparison with MobaXterm.

## Import from SecureCRT

Click **⇪ Import SecureCRT**. **Shift+click** to choose a different folder yourself. TermHub looks for the default `%APPDATA%\VanDyke\Config\Sessions` folder; if it is not there, it asks you to pick the `Sessions` folder (SecureCRT: *Options → Global Options → General → Configuration Paths* shows where it is).

- **Imported:** SSH2/SSH1, Telnet, Serial and RDP sessions (host, port, username, key file, serial settings). Subfolders become TermHub folders.
- **Not imported:** passwords (SecureCRT keeps them encrypted; TermHub asks on first connect), other protocols (reported as skipped), and `Default.ini`, `Global.ini` and folder metadata files.
- Importing again updates sessions instead of duplicating them. Saved passwords are kept only if host, port and user are unchanged.
- The field names are read from SecureCRT's session `.ini` format and tested on synthetic sessions only. If a real session imports wrong, send me a copy with host and user replaced.

## Import from MobaXterm

Click **⇪ Import MobaXterm**. **Shift+click** to choose another `MobaXterm.ini` (or `.mxtsessions`) file yourself; the plain click imports the one it finds automatically and never opens a file dialog. TermHub finds `MobaXterm.ini` on its own: it checks the registry `LastIniPath`, then Documents and OneDrive Documents, then `%APPDATA%`. If none is found, it asks you to pick the file.

- **Imported:** SSH, Telnet, RDP, VNC, Serial, WSL and local-shell sessions, with their folders.
- **Not imported:** passwords. MobaXterm keeps them encrypted. TermHub asks for each password once on first connect and then stores it encrypted.
- **Re-running is safe:** existing sessions are updated, not duplicated.

## AI panel: any AI model (built in)

Click **✦ AI** in the toolbar, or press `Ctrl+Shift+A`. A chat panel opens beside your terminals.

**Setup:** open ⚙ in the panel, pick the **AI provider**, choose or type a **model**, and paste your API key:

| Provider | Base URL (pre-filled) | Example models |
|---|---|---|
| Claude (Anthropic) | Anthropic API | claude-opus-5-5 |
| OpenAI (ChatGPT) | `https://api.openai.com/v1` | gpt-5, gpt-4.1 |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta/openai` | gemini-2.5-pro, gemini-2.5-flash |
| DeepSeek | `https://api.deepseek.com` | deepseek-chat, deepseek-reasoner |
| OpenRouter | `https://openrouter.ai/api/v1` | hundreds of models (`openai/…`, `google/…`, `meta-llama/…`, `qwen/…`) |
| Groq | `https://api.groq.com/openai/v1` | llama-3.3-70b-versatile |
| Mistral | `https://api.mistral.ai/v1` | mistral-large-latest |
| xAI Grok | `https://api.x.ai/v1` | grok-4 |
| Ollama (local) | `http://localhost:11434/v1` | any model you pulled (no key needed) |
| LM Studio (local) | `http://localhost:1234/v1` | the loaded model (no key needed) |
| Custom | any OpenAI-compatible endpoint | anything (vLLM, LocalAI, company gateway, Azure-style proxies) |

The model lists are only suggestions: type any model id the provider offers. The model must support **tool (function) calling**, because that is how it drives TermHub. Base URLs must be `https://`; plain `http://` is accepted only for this PC or a private LAN address (e.g. Ollama on another machine).

Usage is billed to that provider's account. Each provider keeps its own key, model and URL (keys encrypted on this PC); switching provider starts a new conversation. Every provider uses the same tools and the same Allow/Deny approvals described below; "Claude" below means whichever model you picked.

Claude works through the same tools as the MCP server:
- finding sessions
- opening consoles
- running commands
- applying config
- SFTP

Every connection it opens shows up as a 🤖 tab, so you can watch it type.

**Ask before changes** is on by default. Claude stops and shows an Allow/Deny card before any of these:
- config lines
- `write`/`copy`/`reload`/`erase`/`delete`/`shutdown`-type commands
- answering `[confirm]`
- a serial BREAK
- overwriting files

Claude never saves config unless you ask.

**Other controls:**

| Control | What it does |
|---|---|
| ■ Stop | Interrupts Claude mid-task |
| New chat | Starts a fresh conversation |
| Effort | Sets how hard Claude thinks. Low is fast and cheap; High (the default) is best for config and troubleshooting |
| "this device" / "this tab" | Refers to the terminal tab you're looking at |

**Technical details:**
- Model: `claude-opus-5-5`, streaming.
- Refusal fallback is enabled (`fallbacks: "default"`), so if a request is declined it can be answered by a fallback model.
- The agent loop runs locally in TermHub's main process ([src/assistant.ts](src/assistant.ts)).

## AI integration (MCP)

When TermHub starts, it opens a control API on `127.0.0.1` only. A random token protects it, written to `%APPDATA%\termhub\control.json`. Set `TERMHUB_NO_AI=1` to disable it.

`mcp/termhub-mcp.mjs` is an MCP stdio server that connects to that API. Register it with Claude Code:

```bash
claude mcp add --scope user termhub -- node "C:\path\to\termhub\mcp\termhub-mcp.mjs"
```

Opening Claude Code inside this folder also picks it up from `.mcp.json`.

**Installed exe (no Node.js needed):** the installer ships a self-contained copy at `resources\mcp\termhub-mcp.mjs` (default install folder `%LOCALAPPDATA%\Programs\TermHub`). TermHub.exe can run it itself:

```json
{ "mcpServers": { "termhub": {
  "command": "C:\\Users\\<you>\\AppData\\Local\\Programs\\TermHub\\TermHub.exe",
  "args": ["C:\\Users\\<you>\\AppData\\Local\\Programs\\TermHub\\resources\\mcp\\termhub-mcp.mjs"],
  "env": { "ELECTRON_RUN_AS_NODE": "1" } } } }
```

Any MCP-capable AI client (Claude Code, Claude Desktop, Cursor, and others) can use this server.

### Connect an AI client step by step

1. **Start TermHub** and leave the window open. The MCP server only works while the app runs (it reads `%APPDATA%\termhub\control.json` on Windows, `~/Library/Application Support/termhub/control.json` on macOS, `~/.config/termhub/control.json` on Linux).
2. **Register the server** in your client:
   - Claude Code: `claude mcp add --scope user termhub -- node "C:\path\to\termhub\mcp\termhub-mcp.mjs"` (run `npm install` once in the repo first).
   - Claude Desktop, Cursor and other clients: add the same `command`/`args` block as the JSON example above to the client's MCP config file, then restart the client.
3. **Check the connection.** In Claude Code run `/mcp` and look for `termhub` as connected, or `claude mcp list`. Then ask: *"List my TermHub sessions."*
4. **Ask for work**, for example *"Open CORE-RTR-01 and show the interface status."* The session opens as a 🤖 tab, so you can watch the commands and type into it yourself.

![A tab opened by an AI client over MCP, marked with the robot icon](docs/screenshots/mcp-ai-tab.png)

### Using it

Talk to your AI client normally; it picks the tools itself. Example prompts:

| You say | What happens |
|---|---|
| "List my TermHub sessions" | `list_sessions` returns names, folders and types (never passwords) |
| "Open CORE-RTR-01 and show interface status" | `open_session` opens a 🤖 tab, `run_command` runs the command and returns its output |
| "On the tab I have open, set Gi0/2 description UPLINK and no shut" | `list_connections` finds your tab, `send_config_lines` applies the lines |
| "Console into COM6 and send a BREAK" | `send_break` for ROMMON / password recovery |
| "Download /var/log/syslog from DC-SW-01" | `sftp_download` (also `sftp_list`, `sftp_read_file`, `sftp_upload`) |
| "Close the connection when you are done" | `close_connection` |

Good to know:
- The AI works in the same tabs you see, so you can read along, type in the tab, or close it to stop the AI.
- Sessions that need a password must already have it saved in TermHub (or use a key); the AI never sees or asks for passwords.
- Review config changes before you let the AI run them; tell it "show me the commands first" if you want to approve each change.
- Several clients can connect at once, and all of them act on the one running TermHub window.

### Claude Code gives the order, TermHub runs it

Claude Code (left, in a plain `cmd` window) is told to open a router, show its interface status and change an interface. It does the work through the TermHub MCP server, and TermHub (right) runs the commands in a 🤖 tab you can watch. The status bar shows `AI sending 3 config line(s)`.

![Claude Code working through MCP while TermHub applies the config](docs/screenshots/claude-code-mcp-executing.png)

![Claude Code's summary, with the applied config visible in TermHub](docs/screenshots/claude-code-mcp-done.png)

The screenshots use a demo TermHub with made-up sessions and a fake router; the organisation notice in the Claude Code banner is redacted. The demo router does not update its status table after a config change, so Claude Code reports Gi0/2 as still down.

Available tools: `list_sessions`, `list_connections`, `open_session`, `run_command`, `read_output`, `send_input`, `send_config_lines`, `send_break`, `close_connection`, `list_serial_ports`, `import_mobaxterm`, `sftp_list`, `sftp_read_file`, `sftp_write_file`, `sftp_upload`, `sftp_download`.

Troubleshooting:
- *"TermHub is not running"*: start the app; if you set `TERMHUB_NO_AI=1` the control API is off.
- Custom profile folder: set `TERMHUB_CONTROL_FILE` to the path of that profile's `control.json` in the client's `env`.
- The token in `control.json` is private. Do not copy it into configs or share it.

The TermHub window must be running. Every session the AI opens appears as a 🤖 tab, so you can watch it work and take over.

| Tool | Purpose |
|---|---|
| `list_sessions`, `list_connections` | Saved sessions (never includes secrets) and open tabs |
| `open_session` | Open a saved session by name or id, or an ad-hoc one, e.g. `{kind:"serial", serialPath:"COM6", baudRate:9600}` |
| `run_command` | **Linux SSH:** runs on an exec channel and returns exact stdout, stderr and exit code. **Serial, Telnet, or SSH with `interactive:true`:** waits for the device prompt (`>`, `#`, `[confirm]`, `Password:`, `rommon`) and auto-answers `--More--` |
| `send_config_lines` | Runs `conf t`, then each line, then `end`. Stops at the first `% Invalid input` and returns the failing line. **Does not save the config.** |
| `send_input` | Raw keystrokes, e.g. answering `[confirm]` or sending Ctrl-C (`\x03`) |
| `read_output` | Terminal output with ANSI codes removed, readable incrementally using a cursor |
| `send_break` | Serial BREAK |
| `list_serial_ports` | COM ports on this PC |
| `sftp_list` / `sftp_read_file` / `sftp_write_file` / `sftp_upload` / `sftp_download` | Remote file access over SFTP |
| `import_mobaxterm` | Same as the import button |
| `close_connection` | Close a tab |

Example request to the AI: *"Console into the switch on COM6, check `show ip int brief`, and if Gi0/2 is down, give it description UPLINK and no shutdown."*

## Security

TermHub talks to production network gear, so it is locked down by default:

| Area | What TermHub does |
|---|---|
| Secrets at rest | Passwords, passphrases and API keys are encrypted with Windows DPAPI (Electron `safeStorage`). If encryption is unavailable, TermHub refuses to save rather than storing plain text. Passwords are never sent to the renderer, the AI, or MCP clients. |
| SSH host keys | Verified on every connection (`known_hosts.json`). First connection asks you to trust the fingerprint; a changed key shows a warning and is refused unless you explicitly accept it. Keyboard-interactive login only answers password prompts. Legacy algorithms (for old Cisco IOS) are fallbacks only, and host-key checking still applies. |
| App window | Renderer runs sandboxed with context isolation and a strict CSP; no Node.js in the page. New windows and navigation are blocked; links open in your browser. |
| AI assistant | Only plainly read-only commands (`show …`, `display …`, `ping`, `traceroute`, `terminal length`) run without asking. Everything else, including abbreviations, raw keystrokes, multi-command strings, config, BREAK and file writes, needs your Allow. It cannot open a local shell. Device output is treated as untrusted, and secrets in it (`secret`, `password`, SNMP communities, keys) are redacted before it reaches the AI provider. |
| AI providers | Device output you share is sent to the provider you chose. Check your company's data policy first (DeepSeek, for example, stores data in China). Local models (Ollama, LM Studio) keep everything on your machine or LAN. API keys are only ever sent to the provider's own base URL, over https. |
| Local control API (MCP) | Listens on `127.0.0.1` only and needs a random 192-bit token from `control.json` in your profile. Requests from web pages (with an `Origin` header) are refused. Anyone who can read your profile folder can drive TermHub, so keep it private. |
| VNC bridge | Local WebSocket with a random one-time path, accepts only the app itself, and allows a single connection. |
| MobaXterm import | Reads usernames only, never MobaXterm passwords. A re-import that changes a session's host clears its saved password, so a modified `.ini` cannot redirect your credentials. |
| Session logs | Written as plain text to the folder you choose (default `Documents\TermHub\logs`). They can contain device configuration, so pick a private folder. |

`npm run qa:security` runs the security regression tests.

## QA

```bash
npm test             # unit tests (no Electron or servers needed; also run by CI)
npm run qa:servers   # in one terminal: local SSH+SFTP, legacy SSH, Cisco-like telnet, VNC fixtures
npm run qa           # core UI + every MCP tool
npm run qa:features  # logging, jump host, tunnels, snippets, highlighting, portable mode
npm run qa:claude    # AI panel with Claude (mock API)
npm run qa:deepseek  # AI panel with OpenAI-compatible providers: DeepSeek, custom endpoint, local model (mock API)
npm run qa:layout    # file panel, resizable panels, legacy-algorithm SSH
npm run qa:security  # security regression tests
```

Every suite uses a temporary profile and fake data. Screenshots go to `qa/screenshots/` (not committed). Set `TERMHUB_EXE=release\win-unpacked\TermHub.exe` to run any suite against the packaged app instead of the developer build.

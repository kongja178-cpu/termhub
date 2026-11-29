# TermHub vs MobaXterm (incl. the "MobaXterm-Chinese-Simplified" build)

[RipplePiam/MobaXterm-Chinese-Simplified](https://github.com/RipplePiam/MobaXterm-Chinese-Simplified) is MobaXterm Home Edition 24.3 (portable) with the interface translated into Simplified Chinese. Its author states that it makes no functional changes. Comparing against it therefore means comparing against MobaXterm itself. TermHub's interface is English.

✅ = supported · ⚠️ = partial · ❌ = not supported

## Where TermHub is ahead

| Feature | MobaXterm 24.3 (and the Chinese build) | TermHub |
|---|---|---|
| Built-in AI assistant | ❌ | ✅ Claude panel: plain-language requests ("console into COM6 and show down interfaces"). Claude asks Allow/Deny before any change. |
| AI/automation API | ❌ | ✅ MCP server with 16 tools, so Claude Code and other agents can drive sessions, consoles and SFTP |
| Cisco-aware automation | ❌ | ✅ Waits for the device prompt, auto-answers `--More--`, applies config line by line and stops at the first `% Invalid input` |
| Import MobaXterm sessions | n/a | ✅ One click imports sessions and folders. Tested on a real config with 530 sessions. |
| Session tree | ✅ | ✅ Collapsible nested folders with counts, filter by name/IP/COM port, remembered layout |
| Credential storage | Master password | ✅ Windows DPAPI (`safeStorage`) per session; the API key is encrypted the same way |
| Keyword highlighting | ⚠️ (syntax highlighting presets) | ✅ down/error/invalid in red, up/connected in green, warnings in yellow, IPs in cyan; can be turned off |
| Open source, free, no edition limits | ❌ Home edition caps saved sessions and tunnels; Professional is paid | ✅ |
| Language | English (Chinese build: Simplified Chinese) | English |

## Feature parity

| Feature | MobaXterm | TermHub |
|---|---|---|
| Tabbed SSH terminal (xterm-256color) | ✅ | ✅ |
| SFTP side panel (browse, upload, download, mkdir, delete) | ✅ | ✅ |
| Serial console (baud, data bits, parity, stop bits, flow control) | ✅ | ✅ Plus a BREAK button for ROMMON / password recovery |
| Telnet | ✅ | ✅ |
| RDP | ✅ (embedded) | ⚠️ Opens Windows `mstsc` |
| VNC | ✅ | ✅ Embedded (noVNC) |
| Local shell (PowerShell, cmd, WSL) | ✅ | ✅ |
| Multi-execution (type in all tabs) | ✅ | ✅ |
| Session logging to file | ✅ | ✅ Per-tab ⏺ button, per-session "always log", or global auto-log. Plain-text `<session>_YYYYMMDD_HHMMSS.log`. |
| SSH jump host / gateway | ✅ | ✅ Any saved SSH session can be the bastion |
| SSH tunnels (local port forwarding) | ✅ (MobaSSHTunnel) | ✅ Per session: `8080:10.0.0.5:80, 3390:srv:3389` |
| Macros / saved commands | ✅ | ✅ Snippets: multi-line, sent line by line to the active tab or all tabs |
| Portable mode (USB stick) | ✅ | ✅ Put a file named `portable` next to the app; all data goes to `./data` |
| Copy on select, right-click paste | ✅ | ✅ |

## Where MobaXterm is still ahead

| Feature | Notes |
|---|---|
| Embedded X11 server / X11 forwarding | TermHub has no X server. Use VcXsrv if you need remote GUI apps. |
| Bundled Unix tools (Cygwin: bash, grep, rsync…) | TermHub uses your PowerShell or WSL instead. |
| Mosh, FTP, XDMCP | Not implemented. |
| Graphical macro recorder | TermHub snippets are typed text, not recorded keystrokes. |
| Split-pane terminals | TermHub uses tabs only. |
| Single-file portable `.exe` | TermHub runs from its folder (`TermHub.cmd`) and is not yet packaged into one installer. |

## How this was verified

TermHub has three automated end-to-end suites. They drive the real app window with Playwright against local SSH/SFTP, Cisco-like telnet and VNC test servers, plus a stand-in Claude API.

| Command | Covers | Checks |
|---|---|---|
| `npm run qa` | Core features | 64 |
| `npm run qa:claude` | Claude panel | 27 |
| `npm run qa:features` | Logging, jump host, tunnels, snippets, highlighting, settings, portable mode | 26 |

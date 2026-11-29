# Security Policy

## Reporting a vulnerability

Please do **not** open a public issue for security problems.
Use GitHub's private reporting: **Security → Report a vulnerability** on this repository.

Include affected version, reproduction steps, and impact. Do not include real credentials or device data.

## Design notes

- Saved passwords and API keys are stored encrypted (Electron `safeStorage`), never in plaintext.
- The local control server used by the AI assistant and MCP bridge binds to `127.0.0.1` only.
- Config-changing AI actions require explicit user approval in the UI.
- SSH host keys are verified (trust-on-first-use prompt).

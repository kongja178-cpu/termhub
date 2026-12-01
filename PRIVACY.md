# Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

## What TermHub stores
Sessions, settings, known SSH host keys and credentials stay on your PC in `%APPDATA%\termhub` (or the `data` folder in portable mode). Passwords, passphrases and API keys are encrypted with Windows DPAPI. Session logs are plain text in the folder you choose.

## What TermHub sends, and only when you ask
- **SSH, SFTP, Telnet, RDP and VNC** connect only to the hosts you configure.
- **AI assistant (optional, off until you add an API key).** If you open the AI panel and enter a key, the text of your chat and the device output you share are sent to the AI provider you selected (for example Anthropic, OpenAI, Google, DeepSeek, OpenRouter, Groq, Mistral or xAI), or to a local or custom endpoint you configure. Secrets such as passwords, SNMP communities and keys are redacted from device output first. Your API key is sent only to that provider's own base URL over HTTPS. Each provider's own privacy policy applies to data it receives. Local models (Ollama, LM Studio) keep data on your PC or LAN.
- **Disable the AI features:** do not enter an API key, or set the environment variable `TERMHUB_NO_AI=1` to turn off the local control (MCP) API.

## What TermHub does not do
No telemetry, analytics, advertising or crash reporting. The maintainers do not receive any of your data.

## Contact
Security and privacy reports: see [SECURITY.md](SECURITY.md).

# Download TermHub (Windows)

**Windows 10/11, 64-bit only.** Not for macOS or Linux (build from source there, see the main README).

| File | What it is | Direct download |
|---|---|---|
| `TermHub-Setup-0.1.5.exe` | Installer | [Download](https://github.com/kongja178-cpu/termhub/releases/download/v0.1.5/TermHub-Setup-0.1.5.exe) |
| `TermHub-0.1.5-portable.exe` | No install, run anywhere | [Download](https://github.com/kongja178-cpu/termhub/releases/download/v0.1.5/TermHub-0.1.5-portable.exe) |
| `SHA256SUMS-0.1.5.txt` | Checksums to verify the files | [Download](https://github.com/kongja178-cpu/termhub/releases/download/v0.1.5/SHA256SUMS-0.1.5.txt) |

Newer versions: [latest release](https://github.com/kongja178-cpu/termhub/releases/latest) (all versions: [Releases](https://github.com/kongja178-cpu/termhub/releases)).

## Verify the file (recommended)
```
certutil -hashfile TermHub-Setup-0.1.5.exe SHA256
```
The result must match the line for that file in `SHA256SUMS.txt`.

## "Windows protected your PC" (SmartScreen)
The app is **not code-signed yet**, so Windows may warn. Click **More info -> Run anyway**.
Only do this for files you downloaded from this repository's Releases page and verified with the checksum.

## Code signing policy
Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).
Committers, reviewers and approvers: [kongja178-cpu](https://github.com/kongja178-cpu). Privacy policy: [PRIVACY.md](../PRIVACY.md).

## Notes
- Your sessions and saved passwords stay on your PC (encrypted, per Windows user); nothing is uploaded.
- Add your own API key in Settings if you want the AI assistant.
- This repository is read-only for the public; for security reports see [SECURITY.md](../SECURITY.md).

// Launch TermHub. Clears ELECTRON_RUN_AS_NODE, which VS Code terminals set and which makes Electron behave as plain Node.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const electron = createRequire(import.meta.url)('electron');
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env }).on('exit', c => process.exit(c ?? 0));

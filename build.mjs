import { build } from 'esbuild';
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('dist', { recursive: true });
const ext = ['electron', 'ssh2', 'ws', 'serialport', '@homebridge/node-pty-prebuilt-multiarch', 'cpu-features', '@anthropic-ai/sdk', 'zod'];
await build({ entryPoints: ['src/main.ts'], outfile: 'dist/main.js', bundle: true, platform: 'node', format: 'cjs', external: ext, sourcemap: true });
await build({ entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
await build({ entryPoints: ['src/renderer/renderer.ts'], outfile: 'dist/renderer.js', bundle: true, platform: 'browser', format: 'esm', target: 'es2022', sourcemap: true });
cpSync('src/renderer/index.html', 'dist/index.html');
cpSync('src/renderer/style.css', 'dist/style.css');
cpSync('node_modules/@xterm/xterm/css/xterm.css', 'dist/xterm.css');
// MCP server as one self-contained file (shipped next to TermHub.exe; runs with Node or with TermHub.exe itself)
mkdirSync('dist-mcp', { recursive: true });
await build({ entryPoints: ['mcp/termhub-mcp.mjs'], outfile: 'dist-mcp/termhub-mcp.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node20',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'error' });
console.log('build ok');

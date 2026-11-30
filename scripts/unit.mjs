// Unit tests: bundle test/unit/*.test.ts with esbuild (electron replaced by a stub), then run them with node:test.
// No Electron, display or QA servers needed.
import { build } from 'esbuild';
import { readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const SRC = 'test/unit', OUT = 'dist-test';
const files = readdirSync(SRC).filter(f => f.endsWith('.test.ts'));
if (!files.length) { console.error(`no tests in ${SRC}`); process.exit(1); }
rmSync(OUT, { recursive: true, force: true });

const electronStub = {
  name: 'electron-stub',
  setup(b) { b.onResolve({ filter: /^electron$/ }, () => ({ path: resolve('test/stubs/electron.ts') })); },
};
await build({
  entryPoints: files.map(f => join(SRC, f)), outdir: OUT, bundle: true, platform: 'node', format: 'cjs',
  target: 'node20', packages: 'external', plugins: [electronStub], sourcemap: 'inline', logLevel: 'error',
});

const out = files.map(f => join(OUT, f.replace(/\.ts$/, '.js')));
const r = spawnSync(process.execPath, ['--enable-source-maps', '--test', ...out], { stdio: 'inherit' });
process.exit(r.status ?? 1);

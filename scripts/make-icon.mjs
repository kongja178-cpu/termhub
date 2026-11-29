// Renders build/icon.svg to build/icon.png (512x512) using Electron's renderer. Run: npm run icon
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helper = path.join(ROOT, 'build', '.render-icon.cjs');
fs.writeFileSync(helper, `
const { app, BrowserWindow } = require('electron');
const fs = require('fs'); const path = require('path');
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const w = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<html><body style="margin:0;background:transparent">' + svg + '</body></html>'));
  await new Promise(r => setTimeout(r, 300));
  const img = await w.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  fs.writeFileSync(path.join(__dirname, 'icon.png'), img.resize({ width: 512, height: 512 }).toPNG());
  app.quit();
});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
const electron = createRequire(import.meta.url)('electron');
spawn(electron, [helper], { stdio: 'inherit', env }).on('exit', c => { fs.rmSync(helper, { force: true }); console.log(c ? 'icon failed' : 'build/icon.png written'); process.exit(c ?? 0); });

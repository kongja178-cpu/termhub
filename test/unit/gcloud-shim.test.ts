import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { withGcloudShim, GCLOUD_SHIM_PS } from '../../src/gcloud-shim';

test('adds shim to default and explicit powershell on win32 only', () => {
  const out = withGcloudShim('powershell.exe', [], 'win32');
  assert.deepEqual(out.slice(0, 2), ['-NoExit', '-EncodedCommand']);
  assert.equal(Buffer.from(out[2], 'base64').toString('utf16le'), GCLOUD_SHIM_PS);
  assert.equal(withGcloudShim('C:\\Program Files\\PowerShell\\7\\pwsh.exe', ['-NoLogo'], 'win32')[0], '-NoLogo');
  assert.deepEqual(withGcloudShim('powershell.exe', [], 'linux'), []);
});

test('leaves other shells and custom commands alone', () => {
  assert.deepEqual(withGcloudShim('wsl.exe', ['-d', 'Ubuntu'], 'win32'), ['-d', 'Ubuntu']);
  assert.deepEqual(withGcloudShim('cmd.exe', [], 'win32'), []);
  assert.deepEqual(withGcloudShim('powershell.exe', ['-Command', 'dir'], 'win32'), ['-Command', 'dir']);
  assert.deepEqual(withGcloudShim('powershell.exe', ['-File', 'a.ps1'], 'win32'), ['-File', 'a.ps1']);
});

// End-to-end in a real PowerShell with fake gcloud/ssh (no cloud access). Windows only.
const winOnly = process.platform === 'win32' ? test : test.skip;
function run(cmd: string) {
  const dir = mkdtempSync(join(tmpdir(), 'tgs-'));
  try {
    mkdirSync(join(dir, '.ssh'));
    writeFileSync(join(dir, '.ssh', 'google_compute_engine'), 'x');
    writeFileSync(join(dir, 'gcloud.cmd'), [
      '@echo off',
      'echo %*| findstr /c:"instances list" >nul && (echo zone-a& exit /b 0)',
      'echo %*| findstr /c:"instances describe" >nul && (echo 192.0.2.10& exit /b 0)',
      'echo REAL %*',
    ].join('\r\n'));
    writeFileSync(join(dir, 'fakessh.cmd'), '@echo off\r\necho SSH %*');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', `${GCLOUD_SHIM_PS}\n${cmd}`], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir};${process.env.PATH}`, USERPROFILE: dir, HOME: dir, USERNAME: 'tester', TERMHUB_SSH_EXE: join(dir, 'fakessh.cmd') },
    });
    return { out: r.stdout + r.stderr, dir };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

winOnly('compute ssh runs OpenSSH, resolves IP, never real gcloud ssh', () => {
  const { out } = run('gcloud compute ssh vm-1 --zone us-a1');
  assert.match(out, /SSH .*-i .*google_compute_engine/);
  assert.match(out, /-t tester@192\.0\.2\.10/);
  assert.doesNotMatch(out, /REAL/);
});

winOnly('zone lookup, user@host, --command and IAP', () => {
  assert.match(run('gcloud compute ssh bob@vm-1').out, /bob@192\.0\.2\.10/);
  assert.match(run('gcloud compute ssh vm-1 --zone z --command "uptime"').out, /tester@192\.0\.2\.10 uptime/);
  const iap = run('gcloud compute ssh vm-1 --zone z --project p-1 --tunnel-through-iap').out;
  assert.match(iap, /ProxyCommand=.*start-iap-tunnel vm-1 22 --listen-on-stdin --zone z --project p-1/);
  assert.match(iap, /tester@vm-1/);
});

winOnly('other gcloud commands and unknown options pass through', () => {
  assert.match(run('gcloud compute instances list').out, /zone-a/);
  assert.match(run('gcloud auth list').out, /REAL auth list/);
  assert.match(run('gcloud compute ssh vm-1 --ssh-flag=-v').out, /REAL compute ssh vm-1/);
});

winOnly('rejects malicious names without running anything', () => {
  const { out } = run("gcloud compute ssh 'vm;calc' --zone z");
  assert.match(out, /Invalid user, instance, zone or project/);
  assert.doesNotMatch(out, /SSH |REAL/);
  assert.match(run("gcloud compute ssh vm-1 --zone '../x'").out, /Invalid/);
});

import * as path from 'node:path';

// On Windows, `gcloud compute ssh` always launches PuTTY (its bundled putty.exe) in a separate window.
// TermHub's local PowerShell sessions define a `gcloud` function that handles `compute ssh` with OpenSSH
// inside the tab. Every other gcloud command, and any `compute ssh` option the shim does not know, goes to
// the real gcloud unchanged. Limitation: the shim does not push SSH keys to VM metadata, so the key
// ~/.ssh/google_compute_engine must already be authorised on the VM, or in the OS Login profile when OS Login
// is on (true after a previous gcloud ssh).
export const GCLOUD_SHIM_PS = String.raw`
function gcloud {
  $real = Get-Command gcloud.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $real) { Write-Error 'gcloud.cmd not found on PATH'; return }
  $a = @($args)
  $fb = { & $real.Source @a }
  if ($a.Count -lt 3 -or $a[0] -ne 'compute' -or $a[1] -ne 'ssh' -or ($a -contains '--dry-run') -or ($a -contains '--help') -or ($a -contains '-h')) { return (& $fb) }
  $inst = $null; $zone = $null; $proj = $null; $iap = $false; $int = $false; $rcmd = $null
  $key = Join-Path $HOME '.ssh\google_compute_engine'
  for ($i = 2; $i -lt $a.Count; $i++) {
    $t = [string]$a[$i]; $n = $null; $v = $null
    if ($t -match '^--(zone|project|command|ssh-key-file)=(.*)$') { $n = $Matches[1]; $v = $Matches[2] }
    elseif ($t -in '--zone', '--project', '--command', '--ssh-key-file') {
      if ($i + 1 -ge $a.Count) { return (& $fb) }
      $n = $t.Substring(2); $i++; $v = [string]$a[$i]
    }
    elseif ($t -eq '--tunnel-through-iap') { $iap = $true; continue }
    elseif ($t -eq '--internal-ip') { $int = $true; continue }
    elseif ($t.StartsWith('-')) { Write-Host "[termhub] option $t is not supported by the in-tab ssh, using real gcloud (PuTTY)."; return (& $fb) }
    elseif (-not $inst) { $inst = $t; continue }
    else { return (& $fb) }
    switch ($n) { 'zone' { $zone = $v } 'project' { $proj = $v } 'command' { $rcmd = $v } 'ssh-key-file' { $key = $v } }
  }
  if (-not $inst) { return (& $fb) }
  $user = $env:USERNAME -replace '[^A-Za-z0-9_.-]', '_'; $userGiven = $false
  if ($inst -match '^([^@]+)@(.+)$') { $user = $Matches[1]; $inst = $Matches[2]; $userGiven = $true }
  if ($user -notmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$' -or $inst -notmatch '^[a-z]([-a-z0-9]{0,61}[a-z0-9])?$' -or
      ($zone -and $zone -notmatch '^[a-z0-9-]+$') -or ($proj -and $proj -notmatch '^[a-z][a-z0-9:.-]*$')) {
    Write-Error 'Invalid user, instance, zone or project name.'; return
  }
  if (-not (Test-Path -LiteralPath $key)) { Write-Host "[termhub] SSH key $key not found, using real gcloud once to create it."; return (& $fb) }
  $pa = @(); if ($proj) { $pa = @('--project', $proj) }
  if (-not $zone) {
    $zs = @(& $real.Source compute instances list --filter="name=$inst" --format='value(zone.basename())' @pa 2>$null)
    if ($LASTEXITCODE -ne 0 -or $zs.Count -ne 1) { Write-Error "Could not resolve a single zone for '$inst'. Pass --zone."; return }
    $zone = [string]$zs[0]
    if ($zone -notmatch '^[a-z0-9-]+$') { Write-Error 'Unexpected zone value.'; return }
  }
  # Like gcloud: with OS Login on (instance metadata wins over project metadata) log in as the POSIX user of
  # the OS Login profile, not the Windows user name.
  if (-not $userGiven) {
    $ol = [string](& $real.Source compute instances describe $inst --zone $zone --format='value(metadata.items.enable-oslogin)' @pa 2>$null)
    if (-not $ol.Trim()) { $ol = [string](& $real.Source compute project-info describe --format='value(commonInstanceMetadata.items.enable-oslogin)' @pa 2>$null) }
    if ($ol.Trim() -eq 'true') {
      $ou = ([string](& $real.Source compute os-login describe-profile --format='value(posixAccounts[0].username)' 2>$null)).Trim()
      if ($ou -notmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$') { Write-Error 'OS Login is on but no OS Login user name was found. Pass user@instance.'; return }
      $user = $ou
    }
  }
  $ssh = $env:TERMHUB_SSH_EXE
  if (-not $ssh) { $ssh = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh.exe' }
  if (-not (Test-Path -LiteralPath $ssh)) { Write-Error 'OpenSSH client (ssh.exe) not found. Install the Windows OpenSSH Client feature.'; return }
  $kh = Join-Path $HOME '.ssh\google_compute_known_hosts'
  $sa = @('-i', $key, '-o', 'IdentitiesOnly=yes', '-o', "UserKnownHostsFile=$kh", '-o', 'StrictHostKeyChecking=accept-new', '-o', 'CheckHostIP=no')
  if ($iap) {
    $pc = '"' + $real.Source + '" compute start-iap-tunnel ' + $inst + ' 22 --listen-on-stdin --zone ' + $zone
    if ($proj) { $pc += ' --project ' + $proj }
    # Windows PowerShell 5.1 (and Legacy mode in 7.x) drops embedded quotes when passing args to native
    # programs, so the quoted gcloud path (it usually contains "Cloud SDK") would reach ssh.exe split apart.
    if ($PSVersionTable.PSVersion -lt [version]'7.3' -or $PSNativeCommandArgumentPassing -eq 'Legacy') { $pc = $pc -replace '"', '\"' }
    $sa += @('-o', "ProxyCommand=$pc", '-o', "HostKeyAlias=compute.$inst")
    $target = "$user@$inst"
  } else {
    $field = if ($int) { 'networkInterfaces[0].networkIP' } else { 'networkInterfaces[0].accessConfigs[0].natIP' }
    $ip = [string](& $real.Source compute instances describe $inst --zone $zone --format="value($field)" @pa 2>$null)
    $ip = $ip.Trim()
    if ($LASTEXITCODE -ne 0 -or $ip -notmatch '^[0-9.]+$') { Write-Error "Could not get an IP for '$inst' (use --internal-ip or --tunnel-through-iap?)."; return }
    $sa += @('-o', "HostKeyAlias=compute.$inst")
    $target = "$user@$ip"
  }
  if ($rcmd) { $sa += @($target, $rcmd) } else { $sa += @('-t', $target) }
  & $ssh @sa
}
`;

const POWERSHELL = /^(powershell|pwsh)(\.exe)?$/i;

// Returns the arguments to start a local PowerShell with the gcloud shim, or the original args when not applicable.
export function withGcloudShim(shell: string, args: string[], platform: string = process.platform): string[] {
  if (platform !== 'win32') return args;
  if (!POWERSHELL.test(path.win32.basename(shell))) return args;
  if (args.some(a => /^-(c|command|f|file|encodedcommand|ec)$/i.test(a))) return args;
  const encoded = Buffer.from(GCLOUD_SHIM_PS, 'utf16le').toString('base64');
  return [...args, '-NoExit', '-EncodedCommand', encoded];
}

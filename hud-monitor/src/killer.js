'use strict';
// Ending a process safely: never Windows' own critical processes, never HUD Monitor itself, a clear
// warning for anything risky, a check that the PID still belongs to the same program, and administrator
// rights (one UAC prompt) only when Windows refuses without them.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

// Ending these crashes Windows, signs you out or breaks the desktop / security.
const PROTECTED = new Set([
  'system', 'idle', 'system idle process', 'registry', 'secure system', 'memory compression', 'smss', 'csrss', 'wininit',
  'winlogon', 'services', 'lsass', 'lsaiso', 'svchost', 'dwm', 'fontdrvhost', 'sihost', 'wudfhost', 'msmpeng', 'nissrv',
  'securityhealthservice', 'sgrmbroker', 'trustedinstaller', 'audiodg', 'spoolsv', 'conhost', 'ctfmon', 'lsm',
  // Linux equivalents (development)
  'systemd', 'init', 'kthreadd', 'xorg', 'xvfb', 'dbus-daemon'
]);
const CAUTION = {
  explorer: 'Windows Explorer draws the taskbar and desktop. They disappear for a moment and Windows starts Explorer again.',
  librehardwaremonitor: 'This is the sensor reader for CPU temperature and PSU power. They stop until it is started again.',
  searchhost: 'Windows Search restarts by itself.',
  startmenuexperiencehost: 'The Start menu restarts by itself.',
  shellexperiencehost: 'Parts of the taskbar restart by itself.',
  textinputhost: 'The touch keyboard and emoji panel restart by themselves.',
  ollama: 'Loaded AI models are unloaded; running requests fail.',
  vmware: 'Running virtual machines are switched off hard, like pulling the plug.',
  'vmware-vmx': 'This is a running virtual machine. Ending it is like pulling its power plug.',
  vmmem: 'This is the memory of WSL or a Hyper-V VM. Ending it shuts that VM down hard.',
  vmmemwsl: 'This is the memory of WSL. Ending it shuts WSL down hard.'
};
const SERVICE_OWNERS = /^(system|local service|network service|lokaler dienst|netzwerkdienst)$/i;

const base = (name) => String(name || '').toLowerCase().replace(/\.exe$/, '');

// Interface language: the app sets a translator (English text in, translated text out).
let T = (s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined && p[k] !== null ? String(p[k]) : m)) : String(s));
function setTranslator(fn) { if (typeof fn === 'function') T = fn; }

function run(file, args, timeout = 30000) {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// pid → { pid, name, path, created, session, owner } (missing = already exited)
async function processInfo(pids, platform = process.platform) {
  const list = [...new Set(pids.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 256);
  const out = new Map();
  if (!list.length) return out;
  if (platform === 'win32') {
    const filter = list.map((p) => `ProcessId=${p}`).join(' OR ');
    const ps = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='SilentlyContinue'
$r=@(Get-CimInstance Win32_Process -Filter "${filter}" | ForEach-Object {
  $o=$null; try { $w=Invoke-CimMethod -InputObject $_ -MethodName GetOwner; if($w.User){ $o=$w.User } } catch {}
  [pscustomobject]@{ pid=[int]$_.ProcessId; name=[string]$_.Name; path=[string]$_.ExecutablePath; created=$(if($_.CreationDate){ $_.CreationDate.ToUniversalTime().ToString('o') }else{ '' }); session=[int]$_.SessionId; owner=$o } })
[Console]::Out.Write((ConvertTo-Json -Compress -InputObject $r))`;
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
    let arr = [];
    try { const j = JSON.parse(r.stdout.trim() || '[]'); arr = Array.isArray(j) ? j : [j]; } catch (_) { /* none */ }
    for (const p of arr) if (p && p.pid) out.set(Number(p.pid), { pid: Number(p.pid), name: p.name, path: p.path || '', created: p.created || '', session: Number(p.session), owner: p.owner || null });
    return out;
  }
  for (const pid of list) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      let exe = '';
      try { exe = fs.readlinkSync(`/proc/${pid}/exe`); } catch (_) { /* other user */ }
      let uid = null;
      try { uid = fs.statSync(`/proc/${pid}`).uid; } catch (_) { /* gone */ }
      out.set(pid, { pid, name, path: exe, created: String(start), session: 1, owner: uid === 0 ? 'root' : uid === null ? null : String(uid) });
    } catch (_) { /* exited */ }
  }
  return out;
}

// What may happen if this process is ended.
function classify(info, { selfPids = [], windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows', hungFor = 0 } = {}) {
  const name = base(info.name || (info.path ? path.basename(info.path) : ''));
  if (selfPids.includes(info.pid)) return { block: T('This is HUD Monitor itself. Use Quit in the tray menu instead.'), warnings: [] };
  if (info.pid <= 4 || PROTECTED.has(name)) return { block: T('{name} is part of Windows and must keep running. Ending it would crash Windows, sign you out or break the desktop.', { name: info.name || name }), warnings: [] };
  const warnings = [];
  if (CAUTION[name]) warnings.push(T(CAUTION[name]));
  const p = String(info.path || '').toLowerCase();
  if (p && windir && p.startsWith(String(windir).toLowerCase() + '\\')) warnings.push(T('This program is part of Windows. Other things may stop working until you restart.'));
  const service = info.session === 0 || (info.owner && (SERVICE_OWNERS.test(info.owner) || info.owner === 'root'));
  if (service) warnings.push(T('It runs as a background service or for another user, so Windows will ask for administrator rights.'));
  if (hungFor > 0) warnings.push(T('It has not responded for about {n} s.', { n: Math.round(hungFor / 1000) }));
  return { block: null, warnings, service };
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

async function terminate(pids, { elevated = false, platform = process.platform } = {}) {
  const list = pids.map(Number).filter((n) => Number.isInteger(n) && n > 4);
  if (!list.length) return { code: 0 };
  if (platform === 'win32') {
    // No /T: ending a parent must not take its child programs with it (Explorer starts almost everything).
    const args = ['/F', ...list.flatMap((p) => ['/PID', String(p)])];
    if (!elevated) return run('taskkill.exe', args);
    // One UAC prompt for all of them. Cancelling the prompt makes Start-Process fail.
    const argList = args.join(' ');
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `try { $p=Start-Process -FilePath taskkill.exe -ArgumentList '${argList}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`], 120000);
  }
  let code = 0;
  for (const p of list) { try { process.kill(p, 'SIGKILL'); } catch (_) { code = 1; } }
  return { code };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The whole flow. ui: { confirm(opts) → Promise<boolean>, info(opts) → Promise }
async function endProcesses({ pids, label, selfPids = [], hungFor = 0, ui, platform = process.platform, log = () => {} }) {
  const infos = await processInfo(pids, platform);
  if (!infos.size) { await ui.info({ type: 'info', message: T('{label} has already closed.', { label }) }); return { ok: true, ended: 0, failed: 0 }; }
  const allowed = [];
  const blocked = [];
  let warnings = new Set();
  let service = false;
  for (const info of infos.values()) {
    const c = classify(info, { selfPids, hungFor, windir: platform === 'win32' ? undefined : '' });
    if (c.block) blocked.push({ info, why: c.block });
    else { allowed.push(info); c.warnings.forEach((w) => warnings.add(w)); service = service || c.service; }
  }
  if (!allowed.length) {
    await ui.info({ type: 'warning', message: T("{label} can't be ended here", { label }), detail: blocked[0].why });
    return { ok: false, blocked: true, ended: 0, failed: 0 };
  }
  const first = allowed[0];
  const many = allowed.length > 1;
  const lines = [];
  lines.push(many ? `${T('{n} processes', { n: allowed.length })}${blocked.length ? ' ' + T('({n} protected ones are skipped)', { n: blocked.length }) : ''}` : `PID ${first.pid}${first.path ? ` · ${first.path}` : ''}`);
  lines.push('');
  lines.push('• ' + T('The program closes immediately and cannot save anything. Unsaved work in it is lost.'));
  for (const w of warnings) lines.push(`• ${w}`);
  const go = await ui.confirm({ type: 'warning', message: many ? T('End all {n} “{label}” processes?', { n: allowed.length, label }) : T('End “{label}”?', { label }), detail: lines.join('\n'), ok: T('End task') });
  if (!go) return { ok: false, cancelled: true, ended: 0, failed: 0 };

  // The PID may have been reused by another program while the dialog was open.
  const again = await processInfo(allowed.map((i) => i.pid), platform);
  const targets = allowed.filter((i) => { const n = again.get(i.pid); return n && n.created === i.created; }).map((i) => i.pid);
  if (!targets.length) return { ok: true, ended: allowed.length, failed: 0 };

  const r1 = await terminate(targets, { platform });
  log('end task', label, targets.join(','), 'code', r1.code);
  await sleep(900);
  let left = targets.filter(alive);
  if (left.length && platform === 'win32') {
    const elevate = await ui.confirm({ type: 'warning', message: T('Windows refused to end {label}', { label }), detail: `${service ? T('It runs as a service or for another user.') : T('It is protected or runs with higher rights.')} ${T('End it with administrator rights? Windows will ask for permission.')}`, ok: T('Use administrator rights') });
    if (elevate) {
      const r2 = await terminate(left, { elevated: true, platform });
      log('end task elevated', label, left.join(','), 'code', r2.code);
      await sleep(1200);
      left = left.filter(alive);
      if (left.length) {
        await ui.info({ type: 'error', message: T('{label} is still running', { label }), detail: r2.code === 1223 ? T('The administrator prompt was cancelled.') : T('Even with administrator rights Windows did not end it. Some security software protects itself this way.') });
      }
    }
  } else if (left.length) {
    await ui.info({ type: 'error', message: T('{label} is still running', { label }), detail: T('Permission denied.') });
  }
  return { ok: left.length === 0, ended: targets.length - left.length, failed: left.length };
}

module.exports = { setTranslator, PROTECTED, CAUTION, classify, processInfo, terminate, endProcesses, alive, base };

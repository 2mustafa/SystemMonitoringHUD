'use strict';
// System health: the problems worth interrupting you for.
//
//  1. Windows System event log, last 7 days, read without admin rights. Only a curated list of events
//     counts (crashes, hardware errors, disk errors, GPU driver resets …). The hundreds of harmless
//     "errors" every Windows logs (DistributedCOM 10016 and friends) are ignored.
//  2. Live limits: CPU / GPU / drive temperature, RAM, full volumes.
//  3. Drive health: Windows' own verdict (Get-PhysicalDisk), NVMe wear and spare blocks (LibreHardwareMonitor).
//
// Everything here is pure except runPowerShell(); the app wires it together.
const { execFile } = require('child_process');

const DAY = 86400000;
const LEVELS = { ok: -1, info: 0, warning: 1, critical: 2 };

// Interface language: the app sets a translator (English text in, translated text out).
let T = (s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined && p[k] !== null ? String(p[k]) : m)) : String(s));
let LOCALE = undefined;
function setTranslator(fn, locale) { if (typeof fn === 'function') T = fn; LOCALE = locale; }

const EVENTS_PS = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$prov=@('Microsoft-Windows-Kernel-Power','EventLog','Microsoft-Windows-WER-SystemErrorReporting','BugCheck','volmgr','Microsoft-Windows-WHEA-Logger','Display','nvlddmkm','disk','Ntfs','Microsoft-Windows-Ntfs','stornvme','storahci','Microsoft-Windows-Kernel-Processor-Power','Microsoft-Windows-Resource-Exhaustion-Detector','Service Control Manager','Microsoft-Windows-Kernel-PnP')
$since=(Get-Date).AddDays(-7)
$ev=Get-WinEvent -FilterHashtable @{LogName='System'; Level=1,2,3; StartTime=$since} -MaxEvents 6000 | Where-Object { $prov -contains $_.ProviderName }
$out=foreach($e in $ev){
  $m=''; try{ $m=[string]$e.Message }catch{}
  if($m.Length -gt 500){ $m=$m.Substring(0,500) }
  $x=$null
  if($e.Id -eq 6008 -and $e.ProviderName -eq 'EventLog'){
    try{ $s=(($e.Properties[1].Value)+' '+($e.Properties[0].Value)) -replace '[\\u200e\\u200f]',''; $x=([datetime]::Parse($s)).ToUniversalTime().ToString('o') }catch{}
  }
  [pscustomobject]@{t=$e.TimeCreated.ToUniversalTime().ToString('o');id=$e.Id;p=$e.ProviderName;l=[int]$e.Level;r=$e.RecordId;m=$m;x=$x;d=@($e.Properties | Select-Object -First 4 | ForEach-Object { [string]$_.Value })}
}
$boot=$null; try{ $boot=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('o') }catch{}
[Console]::Out.Write((ConvertTo-Json -Compress -Depth 4 -InputObject ([pscustomobject]@{boot=$boot;events=@($out)})))
`;

const DISKS_PS = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$pd=@(Get-PhysicalDisk | ForEach-Object { [pscustomobject]@{n=[string]$_.DeviceId;name=[string]$_.FriendlyName;media=[string]$_.MediaType;bus=[string]$_.BusType;health=[string]$_.HealthStatus;op=(@($_.OperationalStatus) -join ', ');size=[double]$_.Size} })
$vol=@(Get-Partition | Where-Object { $_.DriveLetter } | ForEach-Object { $v=Get-Volume -Partition $_; [pscustomobject]@{disk=[string]$_.DiskNumber;letter=[string]$_.DriveLetter;label=[string]$v.FileSystemLabel;size=[double]$v.Size;free=[double]$v.SizeRemaining} })
[Console]::Out.Write((ConvertTo-Json -Compress -Depth 3 -InputObject ([pscustomobject]@{disks=$pd;volumes=$vol})))
`;

function runPowerShell(script, log, timeout = 60000) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { resolve(null); return; }
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) { log('health: PowerShell failed', String(err.message).slice(0, 300)); resolve(null); return; }
        try { const s = String(stdout).trim().replace(/^﻿/, ''); resolve(s ? JSON.parse(s) : null); } catch (e) { log('health: bad JSON', String(e.message)); resolve(null); }
      });
  });
}

// ---------- event rules ----------
const STOP_CODES = {
  0x0A: 'IRQL_NOT_LESS_OR_EQUAL', 0x1A: 'MEMORY_MANAGEMENT', 0x1E: 'KMODE_EXCEPTION_NOT_HANDLED',
  0x3B: 'SYSTEM_SERVICE_EXCEPTION', 0x50: 'PAGE_FAULT_IN_NONPAGED_AREA', 0x7A: 'KERNEL_DATA_INPAGE_ERROR',
  0x7E: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED', 0x9F: 'DRIVER_POWER_STATE_FAILURE', 0xD1: 'DRIVER_IRQL_NOT_LESS_OR_EQUAL',
  0xEF: 'CRITICAL_PROCESS_DIED', 0x101: 'CLOCK_WATCHDOG_TIMEOUT', 0x116: 'VIDEO_TDR_FAILURE', 0x117: 'VIDEO_TDR_TIMEOUT_DETECTED',
  0x124: 'WHEA_UNCORRECTABLE_ERROR', 0x133: 'DPC_WATCHDOG_VIOLATION', 0x139: 'KERNEL_SECURITY_CHECK_FAILURE',
  0x154: 'UNEXPECTED_STORE_EXCEPTION', 0x1000007E: 'SYSTEM_THREAD_EXCEPTION_NOT_HANDLED_M', 0x1000008E: 'KERNEL_MODE_EXCEPTION_NOT_HANDLED_M'
};
const STOP_HINTS = {
  0x124: 'A hardware error stopped Windows: usually CPU or RAM instability (overclock or undervolt, XMP / EXPO), sometimes heat or the PSU.',
  0x101: 'A CPU core stopped responding: typical of an unstable CPU overclock or undervolt.',
  0x116: 'The graphics driver could not recover: try a clean driver install and stock GPU clocks.',
  0x117: 'The graphics driver timed out: try a clean driver install and stock GPU clocks.',
  0x7A: 'Windows could not read memory back from disk: check the drive and its cable/slot.',
  0x1A: 'Memory management failed: test RAM (Windows Memory Diagnostic / MemTest86) and try without XMP / EXPO.',
  0x50: 'Often a faulty driver or unstable RAM.',
  0x133: 'A driver took too long: often storage (NVMe firmware) or chipset drivers.',
  0x9F: 'A driver failed during sleep / wake: update chipset and GPU drivers.'
};
function stopCode(n) {
  if (!Number.isFinite(n) || n <= 0) return null;
  const hex = '0x' + n.toString(16).toUpperCase().padStart(8, '0');
  const hint = STOP_HINTS[n] || STOP_HINTS[n & 0xFFFF] || null;
  return { code: n, hex, name: STOP_CODES[n] || STOP_CODES[n & 0xFFFF] || null, hint: hint ? T(hint) : null };
}
function stopFromText(s) {
  const m = /0x([0-9a-f]{8})/i.exec(String(s || ''));
  return m ? stopCode(parseInt(m[1], 16)) : null;
}

const ANY = '*';
// p: provider (string or RegExp), id: number | number[] | '*'
const RULES = [
  { p: 'Microsoft-Windows-Kernel-Power', id: 41, level: 'critical', group: 'shutdown', title: 'Unexpected shutdown',
    hint: 'Windows did not shut down cleanly: power loss, a hard reset, a freeze or a crash.' },
  { p: 'EventLog', id: 6008, level: 'critical', group: 'shutdown', title: 'Unexpected shutdown',
    hint: 'Windows did not shut down cleanly: power loss, a hard reset, a freeze or a crash.' },
  { p: /^(Microsoft-Windows-WER-SystemErrorReporting|BugCheck)$/, id: 1001, level: 'critical', group: 'crash', title: 'Blue screen (system crash)',
    hint: 'Windows crashed and restarted. The stop code tells what kind of problem it was.' },
  { p: 'volmgr', id: 161, level: 'warning', title: 'Crash dump could not be saved',
    hint: 'A crash happened but no dump file was written to analyse it. Keep the page file on C: and system-managed.' },
  { p: 'Microsoft-Windows-WHEA-Logger', id: 18, level: 'critical', title: 'Fatal hardware error',
    hint: 'The CPU or memory reported an error it could not correct. Return CPU / RAM settings to stock and test.' },
  { p: 'Microsoft-Windows-WHEA-Logger', id: 19, level: 'warning', title: 'Corrected CPU hardware error',
    hint: 'Nothing crashed yet, but this is often the first sign of an unstable CPU overclock or undervolt (e.g. PBO / Curve Optimizer) or RAM profile (XMP / EXPO).' },
  { p: 'Microsoft-Windows-WHEA-Logger', id: 17, level: 'warning', title: 'Corrected PCIe error',
    hint: 'Usually a PCIe link problem: reseat the GPU or NVMe drive, check a riser cable, or set the slot to a lower PCIe generation.' },
  { p: 'Microsoft-Windows-WHEA-Logger', id: 47, level: 'warning', title: 'Corrected memory error',
    hint: 'RAM reported a corrected error. Test memory and try without XMP / EXPO if it repeats.' },
  { p: 'Microsoft-Windows-WHEA-Logger', id: ANY, level: 'warning', title: 'Hardware error reported',
    hint: 'Windows Hardware Error Architecture logged an error. The details name the component.' },
  { p: 'Display', id: 4101, level: 'warning', title: 'GPU driver stopped responding and recovered',
    hint: 'Once in a while is harmless. If it repeats: clean driver install, stock GPU clocks, check the power cable.' },
  { p: 'nvlddmkm', id: ANY, level: 'warning', title: 'NVIDIA driver error',
    hint: 'One-off errors are harmless. Repeated ones: clean driver install (DDU), stock clocks, firmly seated 12V-2x6 cable.' },
  { p: 'disk', id: 7, level: 'critical', title: 'Bad block on a disk', hint: 'The drive has unreadable sectors. Back up now and check the drive.' },
  { p: 'disk', id: 11, level: 'critical', title: 'Disk controller error', hint: 'The drive or its connection failed. Check the cable / slot and back up.' },
  { p: 'disk', id: 52, level: 'critical', title: 'Disk predicts it will fail soon (SMART)', hint: 'The drive itself warns of failure. Back up immediately and replace it.' },
  { p: 'disk', id: 51, level: 'warning', title: 'Paging error on a disk', hint: 'A read or write to the page file failed. Often a loose cable or a dying drive.' },
  { p: 'disk', id: 153, level: 'warning', title: 'Disk operation had to be retried', hint: 'Occasional retries are harmless; many mean a struggling drive or connection.' },
  { p: 'disk', id: ANY, level: 'warning', title: 'Disk error', hint: 'Windows logged a disk error. Check the drive health below.' },
  { p: /^(Microsoft-Windows-)?Ntfs$/, id: 55, level: 'critical', title: 'File system is corrupt', hint: 'Run "chkdsk /scan" for the drive named in the details.' },
  { p: /^(Microsoft-Windows-)?Ntfs$/, id: 98, level: 'warning', title: 'A drive needs a disk check', hint: 'Run "chkdsk /scan" for the drive named in the details.' },
  { p: /^(Microsoft-Windows-)?Ntfs$/, id: ANY, level: 'warning', title: 'File system error', hint: 'Run "chkdsk /scan" for the drive named in the details.' },
  { p: 'stornvme', id: ANY, level: 'warning', title: 'NVMe controller error', hint: 'Update the SSD firmware and chipset drivers; reseat the drive if it repeats.' },
  { p: 'storahci', id: ANY, level: 'warning', title: 'SATA controller error', hint: 'Check the SATA cable and port.' },
  { p: 'Microsoft-Windows-Kernel-Processor-Power', id: 37, level: 'info', title: 'CPU speed limited by firmware',
    hint: 'The BIOS limited the CPU clock, usually for heat or power. Harmless once at boot; worth a look if it repeats under load.' },
  { p: 'Microsoft-Windows-Resource-Exhaustion-Detector', id: 2004, level: 'warning', title: 'Windows ran low on memory',
    hint: 'The details name the programs using the most memory.' },
  { p: 'Service Control Manager', id: [7031, 7034], level: 'info', title: 'A service crashed', perService: true,
    hint: 'Windows restarts most services by itself. Look closer only if the same one keeps crashing.' },
  { p: 'Service Control Manager', id: [7000, 7001, 7009, 7011, 7023, 7024, 7038], level: 'info', title: 'A service failed to start', perService: true,
    hint: 'Often a leftover from uninstalled software.' },
  { p: 'Microsoft-Windows-Kernel-PnP', id: 219, level: 'info', title: 'A driver failed to load', hint: 'Usually harmless (a device that is not connected).' }
];

function ruleFor(e) {
  const p = String(e.p || '');
  const id = Number(e.id);
  for (const r of RULES) {
    const pOk = r.p instanceof RegExp ? r.p.test(p) : r.p === p;
    if (!pOk) continue;
    if (r.id === ANY || r.id === id || (Array.isArray(r.id) && r.id.includes(id))) return r;
  }
  return null;
}

function firstLine(s) {
  return String(s || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean)[0] || '';
}

// One event → what we show for it.
function describe(e, r) {
  const out = { detail: firstLine(e.m).slice(0, 220), stop: null };
  const d = Array.isArray(e.d) ? e.d : [];
  if (r.group === 'shutdown' && Number(e.id) === 41) {
    const bug = Number(d[0]);
    out.stop = stopCode(bug);
    out.detail = out.stop ? T('Crashed with stop code {code}', { code: `${out.stop.hex}${out.stop.name ? ' ' + out.stop.name : ''}` }) : T('Power loss, hard reset or freeze (no crash code)');
  } else if (r.group === 'crash') {
    out.stop = stopFromText(e.m) || stopFromText(d.join(' '));
    if (out.stop) out.detail = T('Stop code {code}', { code: `${out.stop.hex}${out.stop.name ? ' ' + out.stop.name : ''}` });
  } else if (r.perService && d[0]) {
    out.detail = T('Service: {name}', { name: d[0] });
  }
  return out;
}

// raw: { boot, events } from EVENTS_PS. sessionStart: when this power-on session began (ms).
function eventReport(raw, { sessionStart = null, now = Date.now() } = {}) {
  const events = raw && Array.isArray(raw.events) ? raw.events : raw && raw.events ? [raw.events] : [];
  const boot = sessionStart || (raw && raw.boot ? Date.parse(raw.boot) : null);
  const groups = new Map();
  const shutdownEvents = [];
  for (const e of events) {
    const r = ruleFor(e);
    if (!r) continue;
    const t = Date.parse(e.t);
    if (!Number.isFinite(t) || t < now - 7 * DAY) continue;
    const desc = describe(e, r);
    if (r.group === 'shutdown' || r.group === 'crash') shutdownEvents.push({ t, id: Number(e.id), crashAt: e.x ? Date.parse(e.x) : null, ...desc });
    // Unexpected shutdowns are one group regardless of which of the two events reported them.
    const key = r.group ? `event:${r.group}` : `event:${r.p instanceof RegExp ? String(e.p) : r.p}:${r.id === ANY ? e.id : Array.isArray(r.id) ? r.id.join('-') : r.id}${r.perService && e.d && e.d[0] ? ':' + e.d[0] : ''}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, kind: 'event', level: r.level, title: T(r.title), hint: T(r.hint), provider: String(e.p), eventId: Number(e.id), count: 0, first: t, last: t, detail: desc.detail, stop: desc.stop, times: [] };
      groups.set(key, g);
    }
    // 41 and 6008 for the same incident come within minutes of each other: count incidents, not events.
    if (r.group === 'shutdown' && g.times.some((x) => Math.abs(x - t) < 15 * 60000)) {
      if (desc.stop && !g.stop) { g.stop = desc.stop; g.detail = desc.detail; }
      continue;
    }
    g.count++;
    g.times.push(t);
    if (t < g.first) g.first = t;
    if (t >= g.last) {
      g.last = t; g.eventId = Number(e.id); g.provider = String(e.p);
      if (desc.detail) g.detail = desc.detail;
      if (desc.stop) g.stop = desc.stop;
    }
  }
  // A blue screen also produces an "unexpected shutdown": show it as one crash.
  const crash = groups.get('event:crash');
  const shut = groups.get('event:shutdown');
  if (crash && shut && shut.times.every((t) => crash.times.some((c) => Math.abs(c - t) < 15 * 60000))) groups.delete('event:shutdown');
  else if (shut && shut.stop) { shut.title = T('Crash (unexpected restart)'); }
  for (const g of groups.values()) {
    if (g.stop && g.stop.hint) g.hint = g.stop.hint;
    g.sinceBoot = boot ? g.last >= boot - 2 * 60000 : false;
    delete g.times;
  }

  // How did the previous session end?
  let shutdown = { status: 'clean', at: null, stop: null, detail: T('The last shutdown was clean.') };
  if (boot) {
    const near = shutdownEvents.filter((x) => x.t >= boot - 2 * 60000 && x.t <= boot + 20 * 60000);
    if (near.length) {
      const stop = near.map((x) => x.stop).find(Boolean) || null;
      const at = near.map((x) => x.crashAt).find((x) => Number.isFinite(x)) || null;
      shutdown = stop
        ? { status: 'crash', at, stop, detail: T('Windows crashed: stop code {code}.', { code: `${stop.hex}${stop.name ? ' ' + stop.name : ''}` }) }
        : { status: 'unexpected', at, stop: null, detail: T('The last shutdown was unexpected: power loss, a hard reset or a freeze.') };
    }
  } else {
    shutdown = { status: 'unknown', at: null, stop: null, detail: T('Start time unknown.') };
  }
  const items = [...groups.values()].sort((a, b) => LEVELS[b.level] - LEVELS[a.level] || b.last - a.last);
  return { boot, shutdown, items };
}

// ---------- live limits ----------
const ALERT_DEFAULTS = {
  alertsEnabled: true,
  alertNotify: true,
  alertCpuTemp: 90,
  alertGpuTemp: 85,
  alertRamPct: 92,
  alertDiskPct: 90,
  alertDriveTemp: 70,
  alertWearPct: 80
};

class LiveAlerts {
  constructor() { this.state = {}; }

  // value over limit for holdS seconds → active; back under (limit - clear) → inactive.
  rule(key, value, limit, holdS, clear, now, make) {
    const st = this.state[key] || (this.state[key] = { over: null, active: false, since: null, peak: null });
    if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) { st.over = null; st.active = false; return null; }
    if (value >= limit) {
      if (st.over === null) st.over = now;
      st.peak = st.active ? Math.max(st.peak, value) : value;
      if (!st.active && now - st.over >= holdS * 1000) { st.active = true; st.since = now; }
    } else if (value < limit - clear) {
      st.over = null; st.active = false; st.peak = null;
    } else if (!st.active) {
      st.over = null;
    }
    if (!st.active) return null;
    if (st.peak === null || value > st.peak) st.peak = value;
    return { key, kind: 'live', since: st.since, last: now, count: 1, ...make(value, st.peak) };
  }

  check(model, cfg, drives = [], now = Date.now()) {
    if (cfg.alertsEnabled === false) { this.state = {}; return []; }
    const out = [];
    const add = (x) => { if (x) out.push(x); };
    const c = { ...ALERT_DEFAULTS, ...cfg };
    const cpuT = model && model.cpu ? model.cpu.temp : null;
    add(this.rule('live:cpu-temp', cpuT, Number(c.alertCpuTemp), 20, 5, now, (v, peak) => ({
      level: v >= Number(c.alertCpuTemp) + 5 ? 'critical' : 'warning', title: T('CPU is hot: {v} °C', { v: Math.round(v) }),
      detail: T('Above your limit of {limit} °C for more than 20 s (peak {peak} °C).', { limit: c.alertCpuTemp, peak: Math.round(peak) }),
      hint: T('Check the cooler and pump, dust filters and case airflow. Most desktop CPUs slow themselves down at 95–100 °C.')
    })));
    const gpuT = model && model.gpu ? model.gpu.temp : null;
    add(this.rule('live:gpu-temp', gpuT, Number(c.alertGpuTemp), 20, 5, now, (v, peak) => ({
      level: v >= Number(c.alertGpuTemp) + 5 ? 'critical' : 'warning', title: T('GPU is hot: {v} °C', { v: Math.round(v) }),
      detail: T('Above your limit of {limit} °C for more than 20 s (peak {peak} °C).', { limit: c.alertGpuTemp, peak: Math.round(peak) }),
      hint: T('Check GPU fans and case airflow; a power limit or undervolt lowers heat with little speed loss.')
    })));
    const ram = model && model.ram ? model.ram.load : null;
    add(this.rule('live:ram', ram, Number(c.alertRamPct), 60, 3, now, (v) => ({
      level: v >= 98 ? 'critical' : 'warning', title: T('RAM almost full: {v} %', { v: Math.round(v) }),
      detail: T('Above {limit} % for more than a minute.', { limit: c.alertRamPct }),
      hint: T('Close large programs (browsers, VMs, loaded AI models) before Windows starts swapping.')
    })));
    for (const d of drives) {
      add(this.rule(`live:drive-temp:${d.name}`, d.temp, Number(c.alertDriveTemp), 30, 3, now, (v) => ({
        level: v >= Number(c.alertDriveTemp) + 8 ? 'critical' : 'warning', title: T('{name} is hot: {v} °C', { name: d.name, v: Math.round(v) }),
        detail: T('Above {limit} °C for more than 30 s. Hot NVMe drives slow down to protect themselves.', { limit: c.alertDriveTemp }),
        hint: T('Use the motherboard heatsink for the drive and make sure air reaches it.')
      })));
      for (const v of d.volumes || []) {
        add(this.rule(`live:volume:${v.letter}`, v.usedPct, Number(c.alertDiskPct), 0, 1, now, (u) => ({
          level: u >= 98 ? 'critical' : 'warning', title: T('Drive {letter}: is {v} % full', { letter: v.letter, v: Math.round(u) }),
          detail: T('{free} free of {size}.', { free: fmtGB(v.freeGB), size: fmtGB(v.sizeGB) }),
          hint: T('Windows Settings → System → Storage → Cleanup recommendations frees space quickly.')
        })));
      }
    }
    return out;
  }
}

function fmtGB(gb) {
  if (!Number.isFinite(gb)) return '—';
  return gb >= 1000 ? `${(gb / 1000).toFixed(2)} TB` : `${gb.toFixed(gb >= 100 ? 0 : 1)} GB`;
}

// ---------- drives ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// lhmDrives: from lhm.parse().drives; ps: DISKS_PS output (or null); fallback: [{letter, sizeGB, freeGB}] from the app
function drivesReport(lhmDrives, ps, cfg = {}, fallbackVolumes = []) {
  const c = { ...ALERT_DEFAULTS, ...cfg };
  const pds = ps && ps.disks ? [].concat(ps.disks) : [];
  const vols = ps && ps.volumes ? [].concat(ps.volumes) : [];
  const used = new Set();
  const out = [];
  const volumesFor = (n) => vols.filter((v) => String(v.disk) === String(n) && v.size > 0).map((v) => ({
    letter: String(v.letter).toUpperCase(), label: v.label || '', sizeGB: v.size / 1e9, freeGB: v.free / 1e9, usedPct: 100 * (1 - v.free / v.size)
  })).sort((a, b) => a.letter.localeCompare(b.letter));

  for (const l of lhmDrives || []) {
    const pd = pds.find((p) => !used.has(p.n) && (norm(p.name).includes(norm(l.name)) || norm(l.name).includes(norm(p.name))) && norm(p.name).length > 3);
    if (pd) used.add(pd.n);
    out.push({
      name: l.name, health: pd ? pd.health : null, bus: pd ? pd.bus : null, media: pd ? pd.media : null,
      sizeGB: pd && pd.size ? pd.size / 1e9 : null, temp: l.temp, wearPct: l.wearPct, spare: l.spare, spareThreshold: l.spareThreshold,
      writtenTB: Number.isFinite(l.writtenGB) ? l.writtenGB / 1000 : null, readTB: Number.isFinite(l.readGB) ? l.readGB / 1000 : null,
      volumes: pd ? volumesFor(pd.n) : []
    });
  }
  for (const p of pds) {
    if (used.has(p.n)) continue;
    out.push({ name: p.name, health: p.health, bus: p.bus, media: p.media, sizeGB: p.size ? p.size / 1e9 : null, temp: null, wearPct: null, spare: null, spareThreshold: null, writtenTB: null, readTB: null, volumes: volumesFor(p.n) });
  }
  // Without Windows' disk list, attach the app's own volume reading to the first drive.
  if (!pds.length && fallbackVolumes.length) {
    if (!out.length) out.push({ name: 'System drive', health: null, temp: null, wearPct: null, spare: null, spareThreshold: null, volumes: [] });
    out[0].volumes = fallbackVolumes;
  }

  for (const d of out) {
    d.problems = [];
    const h = String(d.health || '').toLowerCase();
    if (h === 'unhealthy') d.problems.push({ level: 'critical', code: 'unhealthy', text: T('Windows reports this drive as unhealthy. Back up now.') });
    else if (h === 'warning') d.problems.push({ level: 'warning', code: 'health-warning', text: T('Windows reports a drive health warning. Back up and check it.') });
    if (Number.isFinite(d.wearPct)) {
      if (d.wearPct >= 100) d.problems.push({ level: 'critical', code: 'worn', text: T('Worn out: {v} % of rated write life used.', { v: Math.round(d.wearPct) }) });
      else if (d.wearPct >= Number(c.alertWearPct)) d.problems.push({ level: 'warning', code: 'wear', text: T('{v} % of rated write life used.', { v: Math.round(d.wearPct) }) });
    }
    if (Number.isFinite(d.spare) && Number.isFinite(d.spareThreshold) && d.spareThreshold > 0 && d.spare <= d.spareThreshold) {
      d.problems.push({ level: 'critical', code: 'spare', text: T('Spare blocks nearly used up ({v} %, limit {limit} %).', { v: Math.round(d.spare), limit: Math.round(d.spareThreshold) }) });
    }
    d.level = d.problems.reduce((a, p) => (LEVELS[p.level] > LEVELS[a] ? p.level : a), 'ok');
  }
  return out;
}

function driveItems(drives) {
  const out = [];
  for (const d of drives) {
    for (const p of d.problems || []) {
      out.push({ key: `drive:${d.name}:${p.level}:${p.code || ''}`, kind: 'drive', level: p.level, title: p.level === 'critical' ? T('{name}: failing', { name: d.name }) : T('{name}: needs attention', { name: d.name }), detail: p.text, hint: T('Keep a current backup. Wear and spare values come from the drive itself (SMART).'), count: 1, last: null });
    }
  }
  return out;
}

// ---------- combine ----------
const levelOf = (items) => items.reduce((a, i) => (i.level !== 'info' && (a === 'ok' || LEVELS[i.level] > LEVELS[a]) ? i.level : a), 'ok');

// Short enough for the 640 px widget; the settings window has the full story.
function bannerText(i, shutdown) {
  if (i.key === 'event:shutdown' || i.key === 'event:crash') {
    const when = shutdown && shutdown.at ? ` · ${new Date(shutdown.at).toLocaleString(LOCALE || [], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : '';
    if (i.stop) return `${T('Crash')}${when} · ${i.stop.name || i.stop.hex}`;
    return `${T('Unexpected shutdown')}${when}`;
  }
  const times = i.count > 1 ? ` · ${T('{n}× in 7 days', { n: i.count })}` : '';
  return `${i.title}${times}`;
}

// ack: { key: ms } — an item is "seen" when acknowledged after its last occurrence.
function summary({ events = null, live = [], drives = [], ack = {}, now = Date.now() }) {
  const evItems = events ? events.items : [];
  const all = [...live, ...driveItems(drives), ...evItems].map((i) => ({ ...i, acked: i.kind !== 'live' && !!ack[i.key] && (i.last === null || ack[i.key] >= i.last) }));
  const open = all.filter((i) => !i.acked && i.level !== 'info');
  const level = levelOf(open);
  // banner: live problems first, then this boot's crash, then the worst unseen item
  const pick = open.find((i) => i.kind === 'live' && i.level === 'critical') ||
    open.find((i) => (i.key === 'event:crash' || i.key === 'event:shutdown') && i.sinceBoot) ||
    open.slice().sort((a, b) => LEVELS[b.level] - LEVELS[a.level] || (b.last || now) - (a.last || now))[0] || null;
  return {
    level,
    count: open.length,
    banner: pick ? { key: pick.key, level: pick.level, text: bannerText(pick, events && events.shutdown), live: pick.kind === 'live', kill: pick.kill || null } : null,
    shutdown: events ? events.shutdown : null,
    items: all,
    drives,
    checkedAt: now
  };
}

module.exports = {
  setTranslator, EVENTS_PS, DISKS_PS, runPowerShell, RULES, ruleFor, eventReport, stopCode, stopFromText,
  LiveAlerts, ALERT_DEFAULTS, drivesReport, driveItems, summary, fmtGB, LEVELS
};

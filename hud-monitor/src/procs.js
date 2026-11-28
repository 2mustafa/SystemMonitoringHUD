'use strict';
// Which programs use the CPU, RAM, GPU and power, and which windows have stopped responding.
//
// Windows: two long-running PowerShell loops (no admin rights needed)
//   • stats – per-process CPU and private RAM from the "Process" performance counters, per-process GPU
//             engine use and dedicated VRAM from the "GPU Engine" / "GPU Process Memory" counters
//             (the numbers Task Manager shows). Runs only while something on screen shows it.
//   • hung  – IsHungAppWindow() on every top-level window: the "Not responding" Task Manager shows.
// Linux: /proc (used for development and tests).
//
// Power per program is not measured by Windows; it is estimated by sharing the measured CPU package
// power by CPU use and the GPU power by GPU use.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');

const STATS_PS = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
while($true){
  $p=@(Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property Name,IDProcess,PercentProcessorTime,WorkingSetPrivate | Where-Object { $_.IDProcess -ne 0 -and $_.Name -ne '_Total' } | ForEach-Object { ,@([int]$_.IDProcess, ($_.Name -replace '#\\d+$',''), [double]$_.PercentProcessorTime, [double]$_.WorkingSetPrivate) })
  $g=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage | Where-Object { $_.UtilizationPercentage -gt 0 } | ForEach-Object { ,@([string]$_.Name, [double]$_.UtilizationPercentage) })
  $m=@(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUProcessMemory -Property Name,DedicatedUsage | Where-Object { $_.DedicatedUsage -gt 0 } | ForEach-Object { ,@([string]$_.Name, [double]$_.DedicatedUsage) })
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject @{ t=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); cores=[Environment]::ProcessorCount; p=$p; g=$g; m=$m }))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 2500
}
`;

const HUNG_PS = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
Add-Type -Namespace HudWin -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsHungAppWindow(IntPtr hWnd);'
while($true){
  $h=@(Get-Process | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero -and [HudWin.U]::IsHungAppWindow($_.MainWindowHandle) } | ForEach-Object { ,@([int]$_.Id, [string]$_.ProcessName, [string]$_.MainWindowTitle) })
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 3 -InputObject @{ t=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); h=$h }))
  [Console]::Out.Flush()
  Start-Sleep -Seconds 4
}
`;

const IGNORE = new Set(['idle', '_total', 'system idle process']);

// Interface language: the app sets a translator (English text in, translated text out).
let T = (s, p) => (p ? String(s).replace(/\{(\w+)\}/g, (m, k) => (p[k] !== undefined && p[k] !== null ? String(p[k]) : m)) : String(s));
let LOCALE = undefined;
function setTranslator(fn, locale) { if (typeof fn === 'function') T = fn; LOCALE = locale; }

// PowerShell turns a list with one row into just that row; make every list a list of rows.
function rows(x) {
  if (!Array.isArray(x)) return [];
  if (x.length && !Array.isArray(x[0])) return [x];
  return x;
}

// "pid_1234_luid_0x00000000_0x0000D1B2_phys_0_eng_0_engtype_3D" → { pid: 1234, type: '3D' }
function parseGpuInstance(name) {
  const m = /pid_(\d+)_/.exec(String(name));
  if (!m) return null;
  const t = /engtype_(.+)$/.exec(String(name));
  return { pid: Number(m[1]), type: t ? t[1] : '' };
}

// Raw rows → one entry per process.
function perProcess(sample, coresHint) {
  const cores = Math.max(1, Number(sample.cores) || coresHint || 1);
  const byPid = new Map();
  for (const r of rows(sample.p)) {
    const [pid, name, cpuPerCore, ram] = r;
    if (!pid || IGNORE.has(String(name).toLowerCase())) continue;
    byPid.set(Number(pid), { pid: Number(pid), name: String(name), cpu: Math.max(0, Number(cpuPerCore) || 0) / cores, ram: Math.max(0, Number(ram) || 0), gpu: 0, vram: 0 });
  }
  // GPU use: sum the engines of each type (3D, Copy, VideoDecode …), then take the busiest type — like Task Manager.
  const types = new Map();
  for (const [inst, util] of rows(sample.g)) {
    const g = parseGpuInstance(inst);
    if (!g) continue;
    const k = `${g.pid}|${g.type}`;
    types.set(k, (types.get(k) || 0) + (Number(util) || 0));
  }
  for (const [k, v] of types) {
    const pid = Number(k.split('|')[0]);
    const p = byPid.get(pid);
    if (p) p.gpu = Math.min(100, Math.max(p.gpu, v));
  }
  for (const [inst, bytes] of rows(sample.m)) {
    const g = parseGpuInstance(inst);
    const p = g && byPid.get(g.pid);
    if (p) p.vram += Number(bytes) || 0;
  }
  return [...byPid.values()];
}

// One entry per program name (Chrome's 30 processes are one line, like Task Manager's apps).
function groupByName(procs) {
  const groups = new Map();
  for (const p of procs) {
    const key = p.name.toLowerCase();
    let g = groups.get(key);
    if (!g) { g = { key, name: p.name, pids: [], count: 0, cpu: 0, ram: 0, gpu: 0, vram: 0, topPid: p.pid, topScore: -1 }; groups.set(key, g); }
    g.pids.push(p.pid);
    g.count++;
    g.cpu += p.cpu;
    g.ram += p.ram;
    g.gpu = Math.min(100, g.gpu + p.gpu);
    g.vram += p.vram;
    const score = p.cpu * 1e12 + p.gpu * 1e10 + p.ram;
    if (score > g.topScore) { g.topScore = score; g.topPid = p.pid; }
  }
  return [...groups.values()].map(({ topScore, ...g }) => g);
}

// Share measured CPU and GPU power by use. Below half a percent of total use the share is meaningless.
function attributePower(groups, cpuW, gpuW) {
  const cpuTot = groups.reduce((a, g) => a + g.cpu, 0);
  const gpuTot = groups.reduce((a, g) => a + g.gpu, 0);
  for (const g of groups) {
    let w = 0;
    if (Number.isFinite(cpuW) && cpuW > 0 && cpuTot >= 0.5) w += (g.cpu / cpuTot) * cpuW;
    if (Number.isFinite(gpuW) && gpuW > 0 && gpuTot >= 0.5) w += (g.gpu / gpuTot) * gpuW;
    g.watts = w;
  }
  return groups;
}

const METRICS = {
  cpu: { key: 'cpu', min: 0.1 },
  ram: { key: 'ram', min: 1 },
  gpu: { key: 'gpu', min: 0.5 },
  power: { key: 'watts', min: 0.5 }
};
function topBy(groups, metric, n = 3) {
  const m = METRICS[metric];
  return groups.filter((g) => g[m.key] >= m.min).sort((a, b) => b[m.key] - a[m.key]).slice(0, n)
    .map((g) => ({ name: g.name, count: g.count, pid: g.topPid, value: g[m.key] }));
}

// ---------- Linux /proc reader ----------
function readProcLinux(prev, now) {
  const out = [];
  const next = new Map();
  let ids = [];
  try { ids = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)); } catch (_) { return { p: [], next }; }
  const page = 4096;
  const dt = prev && prev.t ? (now - prev.t) / 1000 : 0;
  for (const id of ids) {
    let s;
    try { s = fs.readFileSync(`/proc/${id}/stat`, 'utf8'); } catch (_) { continue; }
    const a = s.indexOf('(');
    const b = s.lastIndexOf(')');
    if (a < 0 || b < 0) continue;
    const name = s.slice(a + 1, b);
    const f = s.slice(b + 2).split(' ');
    const ticks = Number(f[11]) + Number(f[12]);
    const rss = Number(f[21]) * page;
    next.set(id, ticks);
    const before = prev && prev.ticks ? prev.ticks.get(id) : undefined;
    const cpuPerCore = dt > 0 && before !== undefined ? Math.max(0, ((ticks - before) / 100 / dt) * 100) : 0;
    out.push([Number(id), name, cpuPerCore, rss]);
  }
  return { p: out, next };
}

class ProcStats {
  constructor({ log = () => {}, platform = process.platform, now = () => Date.now() } = {}) {
    this.log = log;
    this.platform = platform;
    this.now = now;
    this.cores = os.cpus().length || 1;
    this.groups = [];
    this.at = 0;
    this.hung = new Map(); // pid → { pid, name, title, first, last }
    this.hungAt = 0;
    this.wanted = false;
    this.children = {};
    this.linux = null;
    this.timer = null;
    this.stopped = false;
  }

  // ---------- data in ----------
  ingest(sample) {
    if (!sample) return;
    this.groups = groupByName(perProcess(sample, this.cores));
    this.at = Number(sample.t) || this.now();
  }

  ingestHung(list, now = this.now()) {
    const seen = new Set();
    for (const [pid, name, title] of rows(list)) {
      const id = Number(pid);
      if (!id) continue;
      seen.add(id);
      const h = this.hung.get(id);
      if (h) { h.last = now; h.title = String(title || h.title || ''); } else this.hung.set(id, { pid: id, name: String(name), title: String(title || ''), first: now, last: now });
    }
    for (const id of [...this.hung.keys()]) if (!seen.has(id)) this.hung.delete(id);
    this.hungAt = now;
  }

  // ---------- data out ----------
  snapshot(cpuW, gpuW, n = 3, all = 0) {
    if (!this.at || this.now() - this.at > 15000) return null;
    attributePower(this.groups, cpuW, gpuW);
    const out = {
      at: this.at,
      top: { cpu: topBy(this.groups, 'cpu', n), ram: topBy(this.groups, 'ram', n), gpu: topBy(this.groups, 'gpu', n), power: topBy(this.groups, 'power', n) }
    };
    if (all) {
      out.all = this.groups.slice().sort((a, b) => b.cpu - a.cpu || b.ram - a.ram).slice(0, all)
        .map((g) => ({ name: g.name, count: g.count, pid: g.topPid, cpu: g.cpu, ram: g.ram, gpu: g.gpu, vram: g.vram, watts: g.watts || 0 }));
    }
    return out;
  }

  pidsOf(name) {
    const g = this.groups.find((x) => x.key === String(name).toLowerCase());
    return g ? g.pids.slice() : [];
  }

  // Windows marks a window hung after 5 s; add holdMs more so short stalls (loading a big file) don't alarm.
  hungItems(now = this.now(), holdMs = 10000) {
    const out = [];
    for (const h of this.hung.values()) {
      if (now - h.first < holdMs) continue;
      const secs = Math.round((now - h.first) / 1000) + 5;
      out.push({
        key: `live:hung:${h.pid}`, kind: 'live', level: 'warning', since: h.first, last: now, count: 1,
        title: T('Not responding: {name}', { name: h.name }),
        detail: T(h.title ? '“{title}” has not responded for about {time}.' : 'It has not responded for about {time}.', { title: h.title.slice(0, 80), time: secs < 90 ? T('{n} s', { n: secs }) : T('{n} min', { n: Math.round(secs / 60) }) }),
        hint: T('It may still recover, for example after a long save. End task closes it at once; anything unsaved in it is lost.'),
        kill: { pid: h.pid, name: h.name }
      });
    }
    return out;
  }

  // ---------- samplers ----------
  spawnLoop(name, script, onJson) {
    if (this.children[name] || this.stopped) return;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.children[name] = child;
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim().replace(/^﻿/, '');
        buf = buf.slice(i + 1);
        if (!line) continue;
        try { onJson(JSON.parse(line)); } catch (e) { this.log(`procs ${name}: bad line`, String(e.message)); }
      }
      if (buf.length > 4e6) buf = '';
    });
    child.on('error', (e) => this.log(`procs ${name}`, String(e.message)));
    child.on('exit', (code) => {
      this.children[name] = null;
      if (this.stopped) return;
      const again = name === 'hung' || this.wanted;
      if (again) setTimeout(() => (name === 'hung' ? this.startHung() : this.startStats()), 10000);
      if (code) this.log(`procs ${name} exited ${code}`);
    });
  }

  startStats() {
    if (this.platform === 'win32') this.spawnLoop('stats', STATS_PS, (j) => this.ingest(j));
    else if (this.platform === 'linux' && !this.timer) {
      const tick = () => {
        const now = this.now();
        const r = readProcLinux(this.linux, now);
        if (this.linux) this.ingest({ t: now, cores: this.cores, p: r.p });
        this.linux = { t: now, ticks: r.next };
      };
      tick();
      this.timer = setInterval(tick, 2500);
    }
  }

  stopStats() {
    if (this.children.stats) { try { this.children.stats.kill(); } catch (_) { /* gone */ } this.children.stats = null; }
    if (this.timer) { clearInterval(this.timer); this.timer = null; this.linux = null; }
  }

  startHung() {
    if (this.platform === 'win32') this.spawnLoop('hung', HUNG_PS, (j) => this.ingestHung(j.h, this.now()));
  }

  // Sample processes only while a screen shows them (the CPU cost of the counters is not free).
  setWanted(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) this.startStats(); else this.stopStats();
  }

  stop() {
    this.stopped = true;
    this.stopStats();
    if (this.children.hung) { try { this.children.hung.kill(); } catch (_) { /* gone */ } }
  }
}

module.exports = { setTranslator, ProcStats, perProcess, groupByName, attributePower, topBy, parseGpuInstance, rows, readProcLinux, STATS_PS, HUNG_PS };

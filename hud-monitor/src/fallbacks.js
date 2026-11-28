'use strict';
// GPU and network readings that do not depend on LibreHardwareMonitor.
//   GPU:     nvidia-smi (installed with every NVIDIA driver), streaming once per second
//   Network: Windows adapter byte counters (Get-NetAdapterStatistics) / Linux /proc/net/dev
const { spawn } = require('child_process');
const fs = require('fs');

const VIRTUAL = /vethernet|hyper-v|vmware|virtualbox|loopback|bluetooth|tap-|tap |wan miniport|teredo|isatap|npcap|wireguard tunnel|docker|veth|^lo$|br-|virbr/i;

function nOrNull(s) {
  const v = parseFloat(String(s).trim());
  return Number.isFinite(v) ? v : null;
}

class NvidiaSmi {
  constructor(log) {
    this.log = log;
    this.latest = null;
    this.failures = 0;
    this.proc = null;
    this.stopped = false;
  }
  start() {
    if (this.stopped || this.failures > 5) return;
    const fields = 'name,utilization.gpu,temperature.gpu,clocks.gr,power.draw,memory.used,memory.total,fan.speed,utilization.memory';
    let proc;
    try {
      proc = spawn('nvidia-smi', [`--query-gpu=${fields}`, '--format=csv,noheader,nounits', '-lms', '1000'], { windowsHide: true });
    } catch (e) {
      this.failures = 99;
      return;
    }
    this.proc = proc;
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        const p = line.split(',').map((x) => x.trim());
        if (p.length < 9) continue;
        // with several GPUs one line per GPU follows; keep the first (index 0)
        if (this._lineIndex === undefined || Date.now() - (this._lineTime || 0) > 500) { this._lineIndex = 0; this._lineTime = Date.now(); } else { this._lineIndex++; }
        if (this._lineIndex !== 0) continue;
        this.failures = 0;
        this.latest = {
          name: p[0],
          load: nOrNull(p[1]),
          temp: nOrNull(p[2]),
          clock: nOrNull(p[3]),
          power: nOrNull(p[4]),
          vramUsed: nOrNull(p[5]) !== null ? nOrNull(p[5]) / 1024 : null,
          vramTotal: nOrNull(p[6]) !== null ? nOrNull(p[6]) / 1024 : null,
          fanPct: nOrNull(p[7]),
          memLoad: nOrNull(p[8]),
          ts: Date.now()
        };
      }
    });
    proc.on('error', (e) => {
      if (e.code === 'ENOENT') { this.failures = 99; this.log('nvidia-smi not found — GPU readings need LibreHardwareMonitor'); }
    });
    proc.on('exit', () => {
      this.proc = null;
      if (this.stopped || this.failures >= 99) return;
      this.failures++;
      setTimeout(() => this.start(), 10000);
    });
  }
  get() {
    return this.latest && Date.now() - this.latest.ts < 5000 ? this.latest : null;
  }
  stop() {
    this.stopped = true;
    if (this.proc) try { this.proc.kill(); } catch (_) { /* gone */ }
  }
}

class NetStats {
  constructor(log) {
    this.log = log;
    this.prev = new Map(); // name -> {r, s, t}
    this.rates = new Map(); // name -> {name, downBps, upBps, downGB, upGB}
    this.proc = null;
    this.failures = 0;
    this.stopped = false;
    this.linuxTimer = null;
  }
  update(list, t) {
    for (const a of list) {
      const p = this.prev.get(a.name);
      if (p && t > p.t) {
        const dt = (t - p.t) / 1000;
        this.rates.set(a.name, {
          name: a.name,
          desc: a.desc,
          downBps: Math.max(0, (a.r - p.r) / dt),
          upBps: Math.max(0, (a.s - p.s) / dt),
          downGB: a.r / 1073741824,
          upGB: a.s / 1073741824,
          ts: t
        });
      }
      this.prev.set(a.name, { r: a.r, s: a.s, t });
    }
  }
  start() {
    if (this.stopped) return;
    if (process.platform === 'linux') {
      const read = () => {
        try {
          const rows = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).filter(Boolean).map((l) => {
            const [name, rest] = l.split(':');
            const f = rest.trim().split(/\s+/).map(Number);
            return { name: name.trim(), desc: '', r: f[0], s: f[8] };
          });
          this.update(rows, Date.now());
        } catch (_) { /* ignore */ }
      };
      read();
      this.linuxTimer = setInterval(read, 1000);
      return;
    }
    if (process.platform !== 'win32' || this.failures > 5) return;
    const script = "$ErrorActionPreference='SilentlyContinue';" +
      'while($true){' +
      '$a=@(Get-NetAdapterStatistics | ForEach-Object { [pscustomobject]@{n=$_.Name;d=$_.InterfaceDescription;r=[double]$_.ReceivedBytes;s=[double]$_.SentBytes} });' +
      '[Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $a));[Console]::Out.Flush();' +
      'Start-Sleep -Milliseconds 1000 }';
    let proc;
    try {
      proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { windowsHide: true });
    } catch (e) {
      this.failures = 99;
      return;
    }
    this.proc = proc;
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('[') && !line.startsWith('{')) continue;
        try {
          let arr = JSON.parse(line);
          if (!Array.isArray(arr)) arr = [arr];
          this.failures = 0;
          this.update(arr.map((x) => ({ name: String(x.n), desc: String(x.d || ''), r: Number(x.r) || 0, s: Number(x.s) || 0 })), Date.now());
        } catch (_) { /* partial line */ }
      }
    });
    proc.on('error', (e) => { this.log('network counters unavailable', String(e && e.message)); this.failures = 99; });
    proc.on('exit', () => {
      this.proc = null;
      if (this.stopped || this.failures >= 99) return;
      this.failures++;
      setTimeout(() => this.start(), 10000);
    });
  }
  adapters() {
    return [...this.rates.values()].filter((r) => Date.now() - r.ts < 5000);
  }
  get(wanted) {
    const list = this.adapters();
    if (!list.length) return null;
    if (wanted) {
      const w = String(wanted).toLowerCase();
      const n = (a) => a.name.toLowerCase();
      const hit = list.find((a) => n(a) === w) || list.find((a) => n(a).startsWith(w)) ||
        list.find((a) => n(a).includes(w) || a.desc.toLowerCase().includes(w));
      if (hit) return hit;
    }
    const real = list.filter((a) => !VIRTUAL.test(a.name) && !VIRTUAL.test(a.desc));
    const pool = real.length ? real : list;
    return pool.slice().sort((a, b) => (b.downGB + b.upGB) - (a.downGB + a.upGB))[0];
  }
  stop() {
    this.stopped = true;
    clearInterval(this.linuxTimer);
    if (this.proc) try { this.proc.kill(); } catch (_) { /* gone */ }
  }
}

// Fill gaps in the LibreHardwareMonitor model with fallback readings.
function mergeGpu(lhmGpu, smi) {
  if (!smi) return lhmGpu;
  if (!lhmGpu || (lhmGpu.load == null && lhmGpu.temp == null)) return { ...smi, source: 'nvidia-smi' };
  const g = { ...lhmGpu };
  for (const k of ['load', 'temp', 'clock', 'power', 'vramUsed', 'vramTotal', 'memLoad']) if (g[k] == null && smi[k] != null) g[k] = smi[k];
  if (g.fan == null && smi.fanPct != null) g.fanPct = smi.fanPct;
  return g;
}
function mergeNet(lhmNet, os) {
  if (lhmNet && lhmNet.downBps != null) return lhmNet;
  return os ? { ...os, source: 'os' } : lhmNet;
}

// Laptop battery without LibreHardwareMonitor: Windows' battery classes (no admin rights needed),
// or /sys/class/power_supply on Linux.
const BATTERY_PS = `
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$ErrorActionPreference='SilentlyContinue'
$b=Get-CimInstance Win32_Battery | Select-Object -First 1
if(-not $b){ [Console]::Out.WriteLine('{"none":true}'); exit }
while($true){
  $b=Get-CimInstance Win32_Battery | Select-Object -First 1
  $s=Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus | Select-Object -First 1
  $f=Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity | Select-Object -First 1
  $d=Get-CimInstance -Namespace root\\wmi -ClassName BatteryStaticData | Select-Object -First 1
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject @{ name=[string]$b.Name; level=$b.EstimatedChargeRemaining; status=$b.BatteryStatus; runMin=$b.EstimatedRunTime; online=$s.PowerOnline; charging=$s.Charging; discharging=$s.Discharging; chargeRate=$s.ChargeRate; dischargeRate=$s.DischargeRate; full=$f.FullChargedCapacity; design=$d.DesignedCapacity }))
  [Console]::Out.Flush()
  Start-Sleep -Seconds 10
}
`;

function parseWinBattery(j) {
  if (!j || j.none) return null;
  const level = Number(j.level);
  const discharging = j.discharging === true || (j.online === false && j.charging !== true);
  const charging = j.charging === true;
  const mw = discharging ? Number(j.dischargeRate) : charging ? Number(j.chargeRate) : 0;
  const run = Number(j.runMin);
  const full = Number(j.full), design = Number(j.design);
  return {
    name: j.name || 'Battery',
    level: Number.isFinite(level) ? level : null,
    state: discharging ? 'discharging' : charging ? 'charging' : 'idle',
    watts: Number.isFinite(mw) && mw > 0 ? mw / 1000 : null,
    onAC: !discharging,
    // 71582788 minutes = "unknown" (on AC power)
    remainingS: discharging && Number.isFinite(run) && run > 0 && run < 71582788 ? run * 60 : null,
    wearPct: full > 0 && design > 0 ? Math.max(0, 100 * (1 - full / design)) : null
  };
}

function readLinuxBattery() {
  try {
    const dir = '/sys/class/power_supply';
    const bat = fs.readdirSync(dir).find((d) => /^BAT/i.test(d));
    if (!bat) return null;
    const r = (f) => { try { return fs.readFileSync(`${dir}/${bat}/${f}`, 'utf8').trim(); } catch (_) { return null; } };
    const status = String(r('status') || '').toLowerCase();
    const pw = Number(r('power_now')) || (Number(r('current_now')) * Number(r('voltage_now'))) / 1e6 || null;
    const full = Number(r('energy_full')) || Number(r('charge_full'));
    const design = Number(r('energy_full_design')) || Number(r('charge_full_design'));
    return {
      name: bat, level: Number(r('capacity')),
      state: status === 'discharging' ? 'discharging' : status === 'charging' ? 'charging' : 'idle',
      watts: pw ? pw / 1e6 : null, onAC: status !== 'discharging', remainingS: null,
      wearPct: full > 0 && design > 0 ? Math.max(0, 100 * (1 - full / design)) : null
    };
  } catch (_) { return null; }
}

class BatteryStats {
  constructor(log) { this.log = log; this.last = null; this.at = 0; this.child = null; this.timer = null; this.none = false; }
  start() {
    if (process.platform === 'linux') {
      const tick = () => { this.last = readLinuxBattery(); this.at = Date.now(); };
      tick();
      this.timer = setInterval(tick, 10000);
      return;
    }
    if (process.platform !== 'win32') return;
    this.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', BATTERY_PS], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try { const j = JSON.parse(line); if (j.none) this.none = true; else { this.last = parseWinBattery(j); this.at = Date.now(); } } catch (_) { /* partial */ }
      }
    });
    this.child.on('error', (e) => this.log('battery', String(e.message)));
    this.child.on('exit', () => { this.child = null; });
  }
  get() { return this.last && Date.now() - this.at < 60000 ? this.last : null; }
  stop() { if (this.child) { try { this.child.kill(); } catch (_) { /* gone */ } } if (this.timer) clearInterval(this.timer); }
}

module.exports = { BatteryStats, parseWinBattery, readLinuxBattery, NvidiaSmi, NetStats, mergeGpu, mergeNet, VIRTUAL };

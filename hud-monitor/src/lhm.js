'use strict';
// Turns LibreHardwareMonitor's /data.json tree into the small model the widget draws.
// Uses RawValue (numbers in base units) when present: °C, %, W, MHz, V, RPM,
// Data = GB, SmallData = MB, Throughput = bytes/s, TimeSpan = seconds.

function num(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// Older LibreHardwareMonitor builds have no RawValue: parse "1,2 MB/s", "1432 MB", "4,4 GHz" …
// into the same base units RawValue uses.
function valueWithUnit(str, type) {
  const m = /(-?[\d.,]+)\s*([^\d\s]*)/.exec(String(str || ''));
  if (!m) return null;
  // LibreHardwareMonitor uses fixed-point formats (no thousands separators); ',' is the German decimal mark.
  let n = parseFloat(m[1].replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  const u = m[2].toLowerCase();
  if (type === 'Throughput') {
    const k = { 'b/s': 1, 'kb/s': 1024, 'mb/s': 1048576, 'gb/s': 1073741824 }[u];
    return k ? n * k : n;
  }
  if (type === 'Data' || type === 'SmallData') {
    if (u === 'mb') n /= 1024; else if (u === 'kb') n /= 1048576; else if (u === 'tb') n *= 1024;
    return type === 'SmallData' ? n * 1024 : n; // SmallData stays in MB
  }
  if (type === 'Clock' && u === 'ghz') return n * 1000;
  if (type === 'Voltage' && u === 'mv') return n / 1000;
  return n;
}

const GROUP_TYPES = {
  Temperatures: 'Temperature', Load: 'Load', Clocks: 'Clock', Powers: 'Power', Voltages: 'Voltage',
  Currents: 'Current', Fans: 'Fan', Controls: 'Control', Data: 'Data', Throughput: 'Throughput',
  Levels: 'Level', Factors: 'Factor', Times: 'TimeSpan', Energies: 'Energy', Noises: 'Noise'
};
const ICON_IDS = {
  'cpu.png': 'cpu', 'nvidia.png': 'gpu-nvidia', 'ati.png': 'gpu-amd', 'intel.png': 'gpu-intel',
  'hdd.png': 'disk', 'mainboard.png': 'motherboard', 'chip.png': 'lpc', 'ram.png': 'ram',
  'fan.png': 'cooler', 'nic.png': 'nic', 'power-supply.png': 'psu'
};

// Synthesize a HardwareId for builds that do not send one.
function legacyHardwareId(node, counters) {
  const icon = String(node.ImageURL || '').split('/').pop();
  let kind = ICON_IDS[icon];
  if (!kind) return null;
  if (kind === 'cpu' && !/ryzen|intel|core|cpu|epyc|threadripper|xeon|athlon|processor/i.test(node.Text || '')) return null;
  if (kind === 'ram') return /virtual/i.test(node.Text || '') ? '/vram' : '/ram';
  if (kind === 'motherboard') return '/motherboard';
  const i = counters[kind] = (counters[kind] ?? -1) + 1;
  return kind === 'nic' ? `/nic/legacy${i}` : kind === 'psu' ? `/psu/legacy/${i}` : `/${kind}/${i}`;
}

function collectHardware(root) {
  const list = [];
  const counters = {};
  (function walk(node, hw, groupType) {
    let cur = hw;
    let gType = groupType;
    const kids = node.Children || [];
    const hid = node.HardwareId || (!node.SensorId && kids.length ? legacyHardwareId(node, counters) : null);
    if (hid) {
      cur = { id: String(hid), name: node.Text, sensors: [] };
      list.push(cur);
      gType = null;
    } else if (cur && !node.SensorId && kids.length && GROUP_TYPES[node.Text]) {
      gType = GROUP_TYPES[node.Text];
    }
    const isSensor = node.SensorId || (cur && gType && !kids.length && node.Value !== undefined && node.Value !== '');
    if (isSensor && cur) {
      const type = String(node.Type || gType || '');
      let value = node.RawValue !== undefined ? num(node.RawValue) : valueWithUnit(node.Value, type);
      cur.sensors.push({ id: String(node.SensorId || `${cur.id}/${type}/${node.Text}`), name: String(node.Text || ''), type, value });
    }
    for (const c of kids) walk(c, cur, gType);
  })(root, null, null);
  return list;
}

function matches(name, p) {
  return p instanceof RegExp ? p.test(name) : name === p;
}

// First sensor of `type` whose name matches the earliest pattern in `patterns`.
function pick(hw, type, patterns) {
  if (!hw) return null;
  const types = Array.isArray(type) ? type : [type];
  for (const p of patterns) {
    const s = hw.sensors.find((x) => types.includes(x.type) && matches(x.name, p) && x.value !== null);
    if (s) return s;
  }
  return null;
}
const val = (s) => (s ? s.value : null);

function cpuModel(hw, all, opts) {
  if (!hw) return null;
  const temps = hw.sensors.filter((s) => s.type === 'Temperature' && s.value !== null);
  let temp = val(pick(hw, 'Temperature', ['Core (Tctl/Tdie)', 'CPU Package', 'Core (Tctl)', 'Core (Tdie)', 'CCDs Max (Tdie)', /Package/i]));
  if (temp === null && temps.length) temp = Math.max(...temps.map((s) => s.value));

  let clock = val(pick(hw, 'Clock', ['Cores (Average)']));
  if (clock === null) {
    const cores = hw.sensors.filter((s) => s.type === 'Clock' && /^(CPU )?Core #\d+$/.test(s.name) && s.value > 0);
    if (cores.length) clock = cores.reduce((a, s) => a + s.value, 0) / cores.length;
  }

  // CPU cooler / pump RPM lives on the motherboard Super I/O chip.
  const boards = all.filter((h) => /^\/(lpc|motherboard|mainboard)\b/.test(h.id));
  let fan = null;
  const fanPatterns = [];
  if (opts.cpuFanName) fanPatterns.push(new RegExp(opts.cpuFanName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  fanPatterns.push(/pump|aio/i, /cpu/i);
  for (const b of boards) { fan = val(pick(b, 'Fan', fanPatterns)); if (fan !== null) break; }
  if (fan === null) {
    for (const b of boards) {
      const f = b.sensors.find((s) => s.type === 'Fan' && s.value > 0);
      if (f) { fan = f.value; break; }
    }
  }

  // Every spinning motherboard fan/pump header, for the fans tile.
  const fans = [];
  for (const b of boards) {
    for (const s of b.sensors) {
      if (s.type === 'Fan' && s.value !== null && s.value > 0) fans.push({ name: s.name, rpm: s.value });
    }
  }
  let pump = null;
  for (const b of boards) { pump = val(pick(b, 'Fan', [/pump|aio|w_pump|water/i])); if (pump !== null) break; }

  return {
    name: hw.name,
    fans,
    pump,
    load: val(pick(hw, 'Load', ['CPU Total'])),
    coreMax: val(pick(hw, 'Load', ['CPU Core Max', 'Max Core'])),
    temp,
    clock,
    power: val(pick(hw, 'Power', ['Package', 'CPU Package', /Package/i])),
    volt: val(pick(hw, 'Voltage', [/^Core \(SVI\d TFN\)$/, 'CPU Core', 'Core VIDs', 'Core VID', /^Core/])),
    fan
  };
}

function gpuModel(hw) {
  if (!hw) return null;
  const gb = (s) => (s ? (s.type === 'SmallData' ? s.value / 1024 : s.value) : null);
  const fan = hw.sensors.find((s) => s.type === 'Fan' && s.value !== null);
  return {
    name: hw.name,
    load: val(pick(hw, 'Load', ['GPU Core', 'D3D 3D', /3D/])),
    temp: val(pick(hw, 'Temperature', ['GPU Core', 'GPU Hot Spot', /GPU/])),
    clock: val(pick(hw, 'Clock', ['GPU Core', /Core/])),
    power: val(pick(hw, 'Power', ['GPU Package', 'GPU Board Power', 'GPU Power', /Power|Package/])),
    vramUsed: gb(pick(hw, ['Data', 'SmallData'], ['GPU Memory Used', 'D3D Dedicated Memory Used'])),
    vramTotal: gb(pick(hw, ['Data', 'SmallData'], ['GPU Memory Total'])),
    memLoad: val(pick(hw, 'Load', ['GPU Memory', 'GPU Memory Controller'])),
    hotspot: val(pick(hw, 'Temperature', ['GPU Hot Spot'])),
    volt: val(pick(hw, 'Voltage', ['GPU Core Voltage', /Core/])),
    fan: fan ? fan.value : null
  };
}

function ramModel(hw) {
  if (!hw) return null;
  const used = val(pick(hw, 'Data', ['Memory Used']));
  const avail = val(pick(hw, 'Data', ['Memory Available']));
  return {
    load: val(pick(hw, 'Load', ['Memory'])),
    usedGB: used,
    availGB: avail,
    totalGB: used !== null && avail !== null ? used + avail : null
  };
}

function diskModel(all, diskNumber) {
  const disks = all.filter((h) => /^\/(nvme|ata|scsi|hdd|ssd|disk|ahci|raid|sas|usb|sd|mmc)\/[^/]+$/.test(h.id));
  let hw = disks.find((h) => h.id.split('/')[2] === String(diskNumber));
  if (!hw) hw = disks.find((h) => h.sensors.some((s) => s.type === 'Temperature')) || disks[0];
  if (!hw) return null;
  return {
    name: hw.name,
    temp: val(pick(hw, 'Temperature', [/^Temperature$/, /Composite/i, /.*/])),
    readBps: val(pick(hw, 'Throughput', ['Read Rate'])),
    writeBps: val(pick(hw, 'Throughput', ['Write Rate'])),
    usedPct: val(pick(hw, 'Load', ['Used Space'])),
    activity: val(pick(hw, 'Load', ['Total Activity']))
  };
}

// Every drive LibreHardwareMonitor sees, with its SMART health values (NVMe wear / spare, SSD life).
function drivesModel(all) {
  const disks = all.filter((h) => /^\/(nvme|ata|scsi|hdd|ssd|disk|ahci|raid|sas|usb|sd|mmc)\/[^/]+$/.test(h.id));
  return disks.map((hw) => {
    const remaining = val(pick(hw, 'Level', ['Remaining Life', /Life/i]));
    const used = val(pick(hw, 'Level', ['Percentage Used']));
    const gb = (s) => (s ? (s.type === 'SmallData' ? s.value / 1024 : s.value) : null);
    return {
      id: hw.id,
      name: hw.name,
      temp: val(pick(hw, 'Temperature', [/^Temperature$/, /Composite/i, /.*/])),
      usedPct: val(pick(hw, 'Load', ['Used Space'])),
      wearPct: used !== null ? used : remaining !== null ? 100 - remaining : null,
      spare: val(pick(hw, 'Level', ['Available Spare'])),
      spareThreshold: val(pick(hw, 'Level', ['Available Spare Threshold'])),
      readGB: gb(pick(hw, ['Data', 'SmallData'], ['Data Read', 'Total Bytes Read', /Read/])),
      writtenGB: gb(pick(hw, ['Data', 'SmallData'], ['Data Written', 'Total Bytes Written', /Writ/]))
    };
  });
}

function netModel(all, wanted) {
  const nics = all.filter((h) => h.id.startsWith('/nic/'));
  if (!nics.length) return null;
  let hw = null;
  if (wanted) {
    // Exact name first, so "Ethernet" doesn't pick "vEthernet (Default Switch)"; then prefix, then any part.
    const w = String(wanted).toLowerCase();
    const n = (h) => String(h.name).toLowerCase();
    hw = nics.find((h) => n(h) === w) || nics.find((h) => n(h).startsWith(w)) || nics.find((h) => n(h).includes(w));
  }
  if (!hw) {
    // The internet adapter is the one that has moved the most data.
    const score = (h) => (val(pick(h, 'Data', ['Data Downloaded'])) || 0) + (val(pick(h, 'Data', ['Data Uploaded'])) || 0);
    hw = nics.slice().sort((a, b) => score(b) - score(a))[0];
  }
  return {
    name: hw.name,
    downBps: val(pick(hw, 'Throughput', ['Download Speed'])),
    upBps: val(pick(hw, 'Throughput', ['Upload Speed'])),
    downGB: val(pick(hw, 'Data', ['Data Downloaded'])),
    upGB: val(pick(hw, 'Data', ['Data Uploaded']))
  };
}

// Laptop battery (LibreHardwareMonitor names its rate sensor after the direction: Charge / Discharge Rate).
function batteryModel(all) {
  const hw = all.find((h) => h.id.startsWith('/battery/'));
  if (!hw) return null;
  const level = val(pick(hw, 'Level', ['Charge Level']));
  const wear = val(pick(hw, 'Level', ['Degradation Level']));
  const rateS = pick(hw, 'Power', ['Discharge Rate', 'Charge Rate', 'Charge/Discharge Rate']);
  const rate = val(rateS);
  const state = !rateS || !Number.isFinite(rate) || rate === 0 ? 'idle' : rateS.name === 'Discharge Rate' ? 'discharging' : rateS.name === 'Charge Rate' ? 'charging' : 'idle';
  const remain = pick(hw, 'TimeSpan', ['Remaining Time (Estimated)', /Remaining/]);
  return {
    name: hw.name,
    level,
    state,
    watts: Number.isFinite(rate) ? Math.abs(rate) : null,
    onAC: state !== 'discharging',
    remainingS: remain ? val(remain) : null,
    wearPct: wear
  };
}

function psuModel(all) {
  const hw = all.find((h) => h.id.startsWith('/psu/'));
  if (!hw) return null;
  return {
    name: hw.name,
    inVolts: val(pick(hw, 'Voltage', ['Input'])),
    inAmps: val(pick(hw, 'Current', ['Input'])),
    outWatts: val(pick(hw, 'Power', ['Total watts', 'Total Output', /total/i])),
    uptimeS: val(pick(hw, 'TimeSpan', ['Uptime']))
  };
}

function parse(json, opts = {}) {
  const all = collectHardware(json);
  const cpuHw = all.find((h) => /^\/(amdcpu|intelcpu|cpu)\//.test(h.id));
  const gpus = all.filter((h) => /^\/gpu-(nvidia|amd|intel)\//.test(h.id));
  const gpuHw = gpus.find((h) => h.id.startsWith('/gpu-nvidia/')) || gpus.find((h) => h.id.startsWith('/gpu-amd/')) || gpus[0];
  const ramHw = all.find((h) => h.id === '/ram');
  return {
    cpu: cpuModel(cpuHw, all, opts),
    gpu: gpuModel(gpuHw),
    ram: ramModel(ramHw),
    disk: diskModel(all, opts.diskNumber ?? 0),
    drives: drivesModel(all),
    net: netModel(all, opts.networkAdapter),
    adapters: all.filter((h) => h.id.startsWith('/nic/')).map((h) => h.name),
    psu: psuModel(all),
    battery: batteryModel(all),
    hardware: all.map((h) => ({ id: h.id, name: h.name }))
  };
}

module.exports = { parse, collectHardware, num, valueWithUnit };

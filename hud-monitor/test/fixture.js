'use strict';
// A reduced LibreHardwareMonitor data.json for a made-up test PC (AMD CPU, NVIDIA GPU, USB-linked Corsair PSU).
let id = 0;
const S = (Text, Type, SensorId, RawValue) => ({ id: id++, Text, Type, SensorId, RawValue, Value: '', Min: '', Max: '', Children: [] });
const G = (Text, Children) => ({ id: id++, Text, Children });
const H = (Text, HardwareId, Children) => ({ id: id++, Text, HardwareId, Children });

module.exports = {
  id: id++, Text: 'Sensor', Children: [
    G('DESKTOP-TEST', [
      H('MSI MAG B650 TOMAHAWK WIFI', '/motherboard', [
        H('Nuvoton NCT6798D', '/lpc/nct6798d/0', [
          G('Fans', [S('Fan #1', 'Fan', '/lpc/nct6798d/0/fan/0', 0), S('CPU Fan', 'Fan', '/lpc/nct6798d/0/fan/1', 539), S('Fan #3', 'Fan', '/lpc/nct6798d/0/fan/2', 820), S('W_PUMP+', 'Fan', '/lpc/nct6798d/0/fan/5', 2350)])
        ])
      ]),
      H('AMD Ryzen 7 7700X', '/amdcpu/0', [
        G('Voltages', [S('Core (SVI3 TFN)', 'Voltage', '/amdcpu/0/voltage/0', 1.331), S('Core #1 VID', 'Voltage', '/amdcpu/0/voltage/3', 1.2)]),
        G('Clocks', [S('Bus Speed', 'Clock', '/amdcpu/0/clock/0', 100), S('Cores (Average)', 'Clock', '/amdcpu/0/clock/1', 4434.1), S('Core #1', 'Clock', '/amdcpu/0/clock/2', 5600)]),
        G('Temperatures', [S('Core (Tctl/Tdie)', 'Temperature', '/amdcpu/0/temperature/2', 48.25), S('CCD1 (Tdie)', 'Temperature', '/amdcpu/0/temperature/3', 45)]),
        G('Load', [S('CPU Total', 'Load', '/amdcpu/0/load/0', 3.4), S('CPU Core Max', 'Load', '/amdcpu/0/load/1', 22)]),
        G('Powers', [S('Package', 'Power', '/amdcpu/0/power/0', 74.2)])
      ]),
      H('Total Memory', '/ram', [
        G('Load', [S('Memory', 'Load', '/ram/load/0', 19.0)]),
        G('Data', [S('Memory Used', 'Data', '/ram/data/0', 6.1), S('Memory Available', 'Data', '/ram/data/1', 25.9)])
      ]),
      H('Virtual Memory', '/vram', [G('Load', [S('Memory', 'Load', '/vram/load/0', 30)])]),
      H('NVIDIA GeForce RTX 4070 SUPER', '/gpu-nvidia/0', [
        G('Temperatures', [S('GPU Core', 'Temperature', '/gpu-nvidia/0/temperature/0', 29), S('GPU Hot Spot', 'Temperature', '/gpu-nvidia/0/temperature/2', 37)]),
        G('Load', [S('GPU Core', 'Load', '/gpu-nvidia/0/load/0', 0), S('GPU Memory', 'Load', '/gpu-nvidia/0/load/1', 9)]),
        G('Voltages', [S('GPU Core Voltage', 'Voltage', '/gpu-nvidia/0/voltage/0', 0.8)]),
        G('Clocks', [S('GPU Core', 'Clock', '/gpu-nvidia/0/clock/0', 232), S('GPU Memory', 'Clock', '/gpu-nvidia/0/clock/1', 405)]),
        G('Powers', [S('GPU Package', 'Power', '/gpu-nvidia/0/power/0', 12.4)]),
        G('Fans', [S('GPU Fan 1', 'Fan', '/gpu-nvidia/0/fan/1', 0)]),
        G('Data', [S('GPU Memory Used', 'Data', '/gpu-nvidia/0/data/1', 1.43), S('GPU Memory Total', 'Data', '/gpu-nvidia/0/data/2', 11.99)])
      ]),
      H('Samsung SSD 980 PRO 1TB', '/nvme/0', [
        G('Temperatures', [S('Composite Temperature', 'Temperature', '/nvme/0/temperature/0', 38)]),
        G('Load', [S('Used Space', 'Load', '/nvme/0/load/30', 55), S('Total Activity', 'Load', '/nvme/0/load/53', 4)]),
        G('Throughput', [S('Read Rate', 'Throughput', '/nvme/0/throughput/54', 2100000), S('Write Rate', 'Throughput', '/nvme/0/throughput/55', 6300000)]),
        G('Levels', [S('Available Spare', 'Level', '/nvme/0/level/0', 100), S('Available Spare Threshold', 'Level', '/nvme/0/level/1', 10), S('Percentage Used', 'Level', '/nvme/0/level/2', 3)]),
        G('Data', [S('Data Read', 'Data', '/nvme/0/data/0', 21500), S('Data Written', 'Data', '/nvme/0/data/1', 18200)])
      ]),
      H('Crucial P3 Plus 2TB', '/nvme/1', [G('Temperatures', [S('Composite Temperature', 'Temperature', '/nvme/1/temperature/0', 35)])]),
      H('vEthernet (Default Switch)', '/nic/{AAA}', [
        G('Data', [S('Data Uploaded', 'Data', '/nic/{AAA}/data/2', 0.01), S('Data Downloaded', 'Data', '/nic/{AAA}/data/3', 0.02)]),
        G('Throughput', [S('Upload Speed', 'Throughput', '/nic/{AAA}/throughput/7', 0), S('Download Speed', 'Throughput', '/nic/{AAA}/throughput/8', 0)])
      ]),
      H('Ethernet', '/nic/{BBB}', [
        G('Data', [S('Data Uploaded', 'Data', '/nic/{BBB}/data/2', 0.61), S('Data Downloaded', 'Data', '/nic/{BBB}/data/3', 4.83)]),
        G('Throughput', [S('Upload Speed', 'Throughput', '/nic/{BBB}/throughput/7', 84000), S('Download Speed', 'Throughput', '/nic/{BBB}/throughput/8', 1240000)])
      ]),
      H('Corsair RM850i', '/psu/corsair/0', [
        G('Voltages', [S('Input', 'Voltage', '/psu/corsair/0/voltage/0', 'NaN'), S('+12V', 'Voltage', '/psu/corsair/0/voltage/1', 12.1)]),
        G('Powers', [S('Total watts', 'Power', '/psu/corsair/0/power/0', 128.0)]),
        G('Times', [S('Uptime', 'TimeSpan', '/psu/corsair/0/timespan/0', 11524)])
      ])
    ])
  ]
};

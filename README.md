# HUD Monitor

[![tests](https://github.com/2mustafa/SystemMonitoringHUD/actions/workflows/test.yml/badge.svg)](https://github.com/2mustafa/SystemMonitoringHUD/actions/workflows/test.yml)

A hardware dashboard for Windows desktops and laptops with a sci-fi HUD look. It shows what your PC is doing (CPU, GPU, RAM, drives, network, battery) and what running it costs. It warns you about crashes, hardware errors and failing drives. It also shows which apps use the most, with a safe way to end the ones that hang. Available in English and Persian (فارسی).

![Full-screen dashboard](docs/screenshots/dashboard.jpg)

## Features

- **Live sensors**: CPU and GPU load, temperature, clock, power and voltage; RAM; drive space, temperature and activity; network speed as 5-minute averages.
- **Power and cost**: wall or PSU power (or the battery on laptops), energy since switch-on, today, week and month. Each slice of energy is priced at the moment it was used, with three ways to set the price:
  - **Country average**, updated automatically from Eurostat (EU and neighbouring countries)
  - **Dynamic tariff**: day-ahead exchange price plus your fees
  - **Your own price** in any of 20 currencies (euro, dollar, pound, rial, toman, afghani, …): one price, day and night rates, or **tiered** by monthly use
- **Laptops**: battery level, charging state and time left. On battery the app counts no electricity cost; charging is counted.
- **On-time history** from the Windows event log, so hours when the app wasn't running are still counted (as an estimate).
- **System health**: unexpected shutdowns and crashes (with the stop code), WHEA hardware errors, GPU driver resets and disk errors, plus SSD wear and drive health. Harmless event-log noise is ignored.
- **Live alerts** for CPU, GPU and drive temperature, RAM and full drives, as a header strip and as Windows notifications.
- **Top apps** per section (CPU, GPU, RAM, power) and a Processes page. **End task** asks first, protects Windows' critical processes and only uses administrator rights after asking.
- **Two layouts**: full screen on any monitor, or a 640×420 desktop widget.
- **8 colour themes, 4 panel designs**, built-in wallpapers, or your own image, GIF, slideshow or video.
- **English and Persian** interface, with right-to-left settings and the Persian (solar Hijri) calendar.

### Themes and designs

![Four theme and design combinations](docs/screenshots/themes.jpg)

### Widget: desktop and laptop

![Desktop widget and laptop widget with battery](docs/screenshots/widget.png)

### Settings

| Electricity price | System health | Processes |
|---|---|---|
| ![Electricity price settings](docs/screenshots/settings-price.png) | ![System health page](docs/screenshots/settings-health.png) | ![Processes page](docs/screenshots/settings-processes.png) |

### Persian (فارسی)

| Dashboard | Settings: toman and tiered tariff |
|---|---|
| ![Dashboard in Persian](docs/screenshots/persian.jpg) | ![Persian settings, right to left](docs/screenshots/settings-persian.png) |

*Screenshots show made-up test PCs with sample data.*

## Install

1. Download `HUD-Monitor-Setup-<version>.exe` from [Releases](../../releases).
2. Run it. The installer is not code-signed yet, so Windows SmartScreen may warn you: click **More info → Run anyway**.
3. **Set up sensors** (ticked by default) installs [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) to Program Files. Its web server only answers this PC and needs a password, which the installer creates.
4. **Also install the PawnIO driver** is *not* ticked by default. Tick it only if you want CPU temperature and voltages: it is a signed, open-source kernel driver.
5. Choose your currency and how to price your electricity. You can change both later in Settings.

When you uninstall, the uninstaller offers to remove LibreHardwareMonitor and PawnIO too, but only if HUD Monitor installed them.

**Requirements:** Windows 10 or 11 (x64). Without LibreHardwareMonitor you still get CPU load, RAM, drives, network, the laptop battery and NVIDIA GPU data.

The full manual, including the security model, is in [hud-monitor/README.md](hud-monitor/README.md).

## Build from source

Requires Node.js 20+. Building the installer also needs NSIS (`makensis`) and bash, for example on Linux or WSL.

```bash
cd hud-monitor
npm install
npm start            # run it
npm test             # unit tests (also run by GitHub Actions on every push)
npm run installer    # dist/HUD-Monitor-Setup-<version>.exe
```

Built with Electron.

## Licence

[MIT](LICENSE). Bundled fonts are under the SIL Open Font License.

## Credits

- Sensors: [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) (MPL 2.0) and [PawnIO](https://github.com/namazso/PawnIO.Setup), both downloaded from their official sources, not bundled
- Electricity prices:
  - Country averages: Eurostat (dataset nrg_pc_204)
  - Exchange prices: [Energy-Charts](https://www.energy-charts.info) by Fraunhofer ISE
- Fonts: Oxanium, Rajdhani, Orbitron, Exo 2, Chakra Petch and Vazirmatn (SIL Open Font License)

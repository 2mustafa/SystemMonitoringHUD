# HUD Monitor

A hardware dashboard for Windows desktops and laptops. It shows what your PC is doing (CPU, GPU, RAM, drives, network, battery) and what running it costs, priced at the moment you used the power. It warns you about crashes, hardware errors and failing drives, and shows which apps use the most CPU, memory, GPU and power, with a safe way to end the ones that hang. Use it full screen or as a small desktop widget, with built-in themes and wallpapers, in English or Persian.

Most sensor readings come from **LibreHardwareMonitor** (free, open source), read over its local web server. Without it, HUD Monitor still shows CPU load, RAM, drive space, network, the laptop battery and NVIDIA GPU data, but not CPU temperature, voltages or PSU power.

## 1. Install

Run **HUD-Monitor-Setup-<version>.exe** (it asks for admin rights). The installer is not code-signed yet, so SmartScreen may warn you: click **More info → Run anyway**.

The options page:

| Option | Default | What it does |
|---|---|---|
| Start HUD Monitor when Windows starts | on | Adds it to Windows *Startup apps* |
| Set up sensors (LibreHardwareMonitor) | on | Installs LibreHardwareMonitor to Program Files and starts it hidden at every logon. See [Security](#2-security) |
| Also install the PawnIO driver | **off** | Needed for CPU temperature and voltages. A signed, open-source kernel driver |
| Create a desktop shortcut | on | |

The next page asks for your **currency** and how to price your electricity: **average for my country** (default), **dynamic hourly tariff**, or a **fixed price from my contract**. Country averages and exchange prices only exist in euros; for any other currency, enter your own price. See [section 6](#6-power-and-cost).

- **Silent install:** `HUD-Monitor-Setup-<version>.exe /S` uses the defaults above (sensors on, driver off, country average in euros).
- **Uninstall** from *Settings → Apps*. It asks whether to remove LibreHardwareMonitor and PawnIO as well. Only what HUD Monitor installed itself is removed; a copy you installed before is left alone. A silent uninstall (`/S`) removes them. Your settings and energy history stay in `%APPDATA%\HUD Monitor`.

**Add the sensors later**, or the driver: tray menu → **Set up CPU temperature sensors…**, or Settings → Sensors & data → **Set up sensors…**. It asks whether to include the driver. The log is `%ProgramData%\HUD Monitor\sensor-setup.log`. If CPU temperature still shows "—", send that log.

**PSUs with a USB link** (for example Corsair HXi / RMi): their power reading comes through the PSU's USB cable (motherboard USB 2.0 header).

## 2. Security

LibreHardwareMonitor needs administrator rights to read the hardware, so the sensor setup is built so that nothing else can use those rights:

- **Only trusted copies run as admin.** The setup only accepts a LibreHardwareMonitor that is installed under *Program Files* and that only administrators can change (it checks the folder and file permissions). A copy in *Downloads* or on the desktop is never used. If none is found, it installs one with winget; if winget isn't available, it downloads the official release from GitHub into a temporary folder only administrators can write to.
- **The web server only answers this PC.** It listens on `127.0.0.1:8085`, and a Windows Firewall rule (*HUD Monitor - block sensor web server from the network*) blocks the port from the network as a second guard.
- **It needs a password.** The setup creates a random password, stores only its SHA-256 hash in LibreHardwareMonitor's settings, and gives the password to HUD Monitor in `%ProgramData%\HUD Monitor\sensor-auth.json`. That file is readable only by administrators and the signed-in user. Other programs, other users and other computers get *401 Unauthorized*.
- **The kernel driver is opt-in.** PawnIO is only installed when you tick it. If it has to be downloaded, the setup checks its Authenticode signature first.
- **Everything can be removed.** What the setup installed is recorded in `%ProgramData%\HUD Monitor\installed-components.json`. The uninstaller removes the scheduled task, the firewall rule and the password file, and offers to remove LibreHardwareMonitor and PawnIO.

What stays: the scheduled task *HUD Monitor Sensors* starts LibreHardwareMonitor with your highest rights at logon, so there's no UAC prompt every day.

**Code signing.** The installer and app are not signed yet, which is why SmartScreen warns. Free signing for open-source projects is available from the [SignPath Foundation](https://signpath.org) (it needs the release to be built by an automated pipeline such as GitHub Actions); Microsoft's *Artifact Signing* (formerly Trusted Signing, about $10 a month) is a paid option. Until then you can check a download against the SHA-256 in the release notes: `Get-FileHash .\HUD-Monitor-Setup-<version>.exe`.

## 3. Run it

It opens as a **full-screen dashboard** on the monitor the app is on. The layout scales to any resolution (1080p, 1440p, 4K, ultrawide).

- The **–** button minimizes the dashboard or widget to the taskbar (or to the tray icon when *Show in taskbar* is off). Click the taskbar button or the tray icon to bring it back.
- **Esc** or the ⤡ button switches to the 640×420 **widget**. Drag it to any monitor, then press ⤢ or **F11**, and it goes full screen *on that monitor*. The app remembers the monitor. Win+Shift+← / → also moves the full-screen dashboard.
- **Start with Windows:** on first start HUD Monitor asks whether to add itself to *Startup apps*. Change it any time in Settings → General or in the tray menu.
- **Settings:** the gear icon opens the settings window (General, Appearance, Electricity price, Alerts, System health, Processes, Sensors & data, About). Right-click the gear or the tray icon for the quick menu.
- The **shield** button opens System health. It turns green with a tick when all is well, amber with a ! for warnings and red, pulsing, for problems.
- The widget shows up in the taskbar and in the tray. Turn off **Show in taskbar** if you want only the tray icon.

**Internet** shows the average download/upload speed of the last finished 5-minute window (10:00–10:05, …) in **MB/s**, plus how many MB moved in it. Until the first window finishes, the running average is shown.

**GPU and network are always shown.** Without LibreHardwareMonitor, GPU values come from `nvidia-smi` (installed with every NVIDIA driver) and network speeds from Windows' own adapter counters. Virtual adapters (Hyper-V, VMware, WSL) are skipped unless you pick one under Settings → Sensors & data → *Network adapter*.

### Laptops

The power tile shows a **battery line**: charge level, whether it is charging, and the time left. It comes from LibreHardwareMonitor's battery sensors, or from Windows itself when LibreHardwareMonitor isn't running.

- **On battery**, the watts shown are the battery's discharge rate, and **no electricity cost** is counted: you pay for that energy when you charge.
- **On the charger**, the estimate plus the charge rate is counted.
- Laptops have no PSU telemetry, so watts are estimated from CPU and GPU power plus 12 W for the rest of the laptop (instead of the 45 W used for desktops). You can change that under Settings → Sensors & data → *Rest of the system*.

### Language

Settings → General → **Language**: *Automatic* (Persian if Windows' display language is Persian, otherwise English), *English* or *فارسی*.

In Persian, the settings window is laid out right to left, dates use the Persian (solar Hijri) calendar, and the toman is available as a currency. The dashboards keep their layout; each text reads in its own direction. Numbers use Latin digits so they match the sensor values. The Persian font is Vazirmatn.

### Top apps and End task

The full-screen dashboard shows the **three programs using the most** in each section: CPU and GPU (in their panels), RAM, and Power. Processes of the same program are grouped, like the apps in Task Manager (for example *chrome ×24*). They are only read while the full-screen dashboard or the settings window is open, so the widget costs nothing extra.

**Power per program is an estimate.** Windows doesn't measure it, so the measured CPU package power is shared out by CPU use and the GPU power by GPU use (shown as *~62 W*).

**Settings → Processes** lists the top 25, sortable by CPU, memory, GPU or power, each with an **End…** button.

**Not responding:** a window that hangs for more than about 15 s shows up in the header strip, in a notification and on the Processes page. Click the strip to end it.

**Ending a program** always asks first, and the dialog says what will happen:
- Windows' critical processes (csrss, lsass, winlogon, svchost, dwm …) and HUD Monitor itself **can't** be ended here.
- Extra warnings for Explorer, LibreHardwareMonitor, VM processes (VMware, WSL) and anything that belongs to Windows.
- Only the program itself is ended, not programs it started.
- Before ending, HUD Monitor checks the process ID still belongs to the same program.
- If Windows refuses (services, programs running as administrator), you're asked whether to use **administrator rights**; Windows then shows its UAC prompt.

### System health

HUD Monitor reads the Windows System event log (last 7 days, no admin rights needed) and warns about what matters. If something needs your attention, a strip appears in the header and Windows shows a notification:

| What | Events |
|---|---|
| Unexpected shutdown / crash, with the stop code | Kernel-Power 41, EventLog 6008, BugCheck 1001 |
| Crash dump not saved | volmgr 161 |
| Hardware errors (CPU, memory, PCIe) | WHEA-Logger 17 / 18 / 19 / 47 |
| GPU driver resets | Display 4101, nvlddmkm |
| Disk and file-system errors | disk 7 / 11 / 51 / 52 / 153, Ntfs 55 / 98, stornvme |
| Low memory | Resource-Exhaustion-Detector 2004 |
| Minor (listed, no warning) | CPU limited by firmware (37), services that failed to start, drivers that didn't load |

Everything else, such as the DistributedCOM 10016 errors every Windows logs, is ignored. Repeats are grouped ("3× in 7 days"). **Mark as seen** (or ✕ on the strip) hides an item until it happens again.

**Live alerts** (Settings → Alerts, all adjustable): CPU over 90 °C or GPU over 85 °C for 20 s, RAM over 92 % for a minute, any drive letter over 90 % full, drive over 70 °C, SSD wear over 80 %. **Drives:** Windows' own health verdict, NVMe wear, spare blocks and terabytes written for every drive.

## 4. Themes, designs and backgrounds

**Theme** sets the two accent colours and switches to a matching background:

| Theme | Colours | Background |
|---|---|---|
| Crimson HUD (default) | red / teal | World time map |
| Arctic blue | blue / ice | Circuit chip |
| Electric teal | cyan / orange | Energy core |
| Abyss | indigo / mint | Blue vortex |
| Neon violet | violet / pink | Live (animated) |
| Matrix green | green / lime | Hex grid |
| Amber retro | amber / orange | Carbon |
| Mono steel | white / steel | Plain |

**Design** changes the panel style: **HUD** (angled cut corners), **Glass** (frosted, rounded), **Neon** (glowing edges), **Minimal** (no frames).

**Font**: *Oxanium + Rajdhani* (default), *Orbitron + Exo 2*, *Rajdhani* or *Chakra Petch*.

| Background | What it is |
|---|---|
| **All wallpapers** | Default. The four built-in wallpapers cross-fade in random order every 2 minutes. Works offline. |
| **One wallpaper** | Any single built-in wallpaper. |
| **Live (animated)** | A built-in moving wallpaper in your accent colours. Needs no files. |
| **Image / GIF** | Any picture, including animated GIF, WebP and APNG. |
| **Slideshow** | A folder of images and GIFs, cross-fading every 10 s to 1 h. New files are picked up within 10 minutes. |
| Ink & smoke, Nebula, Hex grid, Carbon, Plain | Static styles. |
| **Video** | An .mp4 or .webm file. |

## 5. On-time history (week / month)

HUD Monitor reads the Windows **System event log** to see when the PC was switched on, shut down, went to sleep and woke up over the last two months:

- The **On-time** tile shows hours on, kWh and cost for today, this week (from Monday) and this month, plus a bar chart of the energy used on each of the last 7 days (hover a bar for its hours and cost).
- For hours when HUD Monitor wasn't running, energy is **estimated** from your average measured power over the last 30 days. The tile shows what share of the month is estimated.
- The header's TODAY and MONTH costs include that estimate.
- The same log gives the real switch-on time, so *since switch-on* stays correct with Windows Fast Startup.
- **Sleep is never counted**, neither as on-time nor as energy:
  - Classic sleep (S3) and hibernate are read from Kernel-Power 42 and Power-Troubleshooter 1 / Kernel-Power 107.
  - **Modern Standby** PCs (S0 low-power idle, check with `powercfg /a`) log Kernel-Power 506 / 507 instead; these are read too.
  - HUD Monitor also records every sleep it sees itself (Windows' suspend/resume message, or its 1-second timer standing still for over 90 seconds), so on-time stays right even on PCs that log no sleep events at all.
- Days that versions before 1.9.1 saved with sleep time counted in are scaled down to the real on-time when shown. Days older than the event log (about 9 weeks) stay as they are.

**Vendor tools (for example Corsair iCUE):** some hold the PSU's USB link and block other programs. If the POWER tile says ESTIMATE instead of PSU or WALL, close the vendor tool and its background service.

## 6. Power and cost

| Label on the tile | Where the watts come from |
|---|---|
| **WALL** | PSU input voltage × input current (true wall draw) |
| **PSU** | PSU total output ÷ efficiency (default 0.90) |
| **BATTERY** | Laptop on battery: the discharge rate (no cost counted) |
| **ESTIMATE** | CPU package + GPU power + the rest of the system (45 W, laptops 12 W), ÷ efficiency |

- **Since on**: energy and cost since the PC was switched on.
- **Today / Month** (header): saved to disk, so they survive restarts.
- **Currency** (Settings → Electricity price): euro, US dollar, pound, Swiss franc, złoty, Czech koruna, Swedish, Norwegian and Danish krone, forint, Turkish lira, Iranian rial, Iranian toman, Afghan afghani, Canadian and Australian dollar, Indian rupee, yen, yuan and UAE dirham.
- **Price**. Each slice of energy is priced at the moment it was used, so night rates, hourly prices and tiers add up correctly:
  - **Country average** (euro only): the national household average including grid fees and taxes, from Eurostat (dataset nrg_pc_204, 2 500–4 999 kWh/year), refreshed weekly. The country comes from Windows' region setting unless you pick one. Offline fallback for Germany: the BDEW 2026 average.
  - **Dynamic tariff** (euro only; Tibber, Ostrom, …): the day-ahead exchange price from Energy-Charts (Fraunhofer ISE) for your zone, × (1 + VAT), plus your fees per kWh. The settings window shows today, tomorrow and the cheapest 3 hours.
  - **My own price**, in any currency:
    - **One price** per kWh.
    - **Day and night**: a night rate and its hours.
    - **Tiered**: the price per kWh rises with the household's total use in a month, as on stepped tariffs (Iran, parts of the USA, India, …). Enter the tiers ("up to 100 kWh: 300 toman, up to 200 kWh: 550, above: 1 800") and roughly how much the **rest of the household** uses per month. The PC's use is added on top, so it is priced at the tier your home has reached by that day of the month.
  - If prices can't be downloaded, the last known value is used.

## 7. Settings file

`%APPDATA%\HUD Monitor\settings.json`. Changes apply as soon as you save. Settings from older versions are converted automatically.

| Key | Default | Meaning |
|---|---|---|
| `language` | `"auto"` | `auto`, `en` or `fa` |
| `currency` | `"EUR"` | ISO code; see the list in section 6. Not `EUR` = always your own price |
| `priceMode` | `"location"` | `location`, `dynamic` or `manual` |
| `priceCountry` | `""` | ISO country code; empty = Windows region |
| `priceZone` | `""` | Bidding zone for `dynamic` (`DE-LU`, `AT`, `NL`, …); empty = from the country |
| `priceSurchargeCt` | `18` | `dynamic`: your fees per kWh in cents, including VAT |
| `priceVatPct` | `19` | `dynamic`: VAT on the exchange price |
| `priceManualKind` | `"flat"` | `manual`: `flat`, `daynight` or `tiered` |
| `pricePerKWh` | `0.35` | `manual`: price per kWh (day rate), in `currency` |
| `priceNightPerKWh`, `priceNightFrom`, `priceNightTo` | `0.28`, `"22:00"`, `"06:00"` | `daynight`: night rate |
| `priceTiers` | `[{"upTo": null, "price": 0.35}]` | `tiered`: price per kWh up to `upTo` kWh per month; `null` = above the last limit |
| `priceTierHomeKWh` | `0` | `tiered`: the rest of the household's use per month |
| `alertsEnabled`, `alertNotify` | `true`, `true` | Live alerts / Windows notifications |
| `alertCpuTemp`, `alertGpuTemp`, `alertDriveTemp` | `90`, `85`, `70` | °C |
| `alertRamPct`, `alertDiskPct`, `alertWearPct` | `92`, `90`, `80` | % |
| `displayMode` | `"fullscreen"` | `fullscreen` or `window` |
| `fontTheme` | `"oxanium"` | `oxanium`, `orbitron`, `rajdhani`, `chakra` |
| `theme` | `"crimson"` | `crimson`, `arctic`, `electric`, `abyss`, `violet`, `matrix`, `amber`, `mono`, `custom` |
| `design` | `"hud"` | `hud`, `glass`, `neon`, `minimal` |
| `background` | `"wallpapers"` | `wallpapers`, `wp:circuit`, `wp:worldmap`, `wp:energy`, `wp:vortex`, `live`, `ink`, `nebula`, `hex`, `carbon`, `plain`, `image`, `slideshow`, `video` |
| `imagePath`, `slideshowDir`, `videoPath` | `""` | Files for `image`, `slideshow` and `video` |
| `slideshowSeconds` | `120` | Seconds per picture |
| `accent`, `accent2` | `#e5322d`, `#1fb5a8` | Accent colours for the `custom` theme |
| `zoom` | `1` | Widget size, 0.5–2 |
| `alwaysOnTop`, `showInTaskbar` | `false`, `true` | Window behaviour |
| `hardwareAcceleration` | `true` | `false` if the window stays black or flickers (restart needed) |
| `diskLetter` | `"C"` | Drive shown in the drive tile |
| `networkAdapter` | `""` | Part of the adapter name; empty = the busiest adapter |
| `psuEfficiency` | `0.9` | Used when the PSU only reports output power |
| `idleBaseWatts` | `45` | Rest-of-system watts for the estimate (laptops use 12 while this is 45) |
| `lhmUrl` | `http://127.0.0.1:8085/data.json` | LibreHardwareMonitor web server |

Energy counters are in `%APPDATA%\HUD Monitor\energy.json` (measured kWh and covered time per day for the last 70 days).

## Troubleshooting

1. **The window doesn't appear.** An older copy may still be running: look for the HUD Monitor icon in the tray (click the ^ next to the clock), or end every *HUD Monitor* process in Task Manager. Starting it again always brings the running window back.
2. **SmartScreen or antivirus.** Unsigned apps get a "Windows protected your PC" warning: *More info → Run anyway*. If your antivirus quarantined the exe, restore it and allow the folder.
3. **Black or flickering window.** Settings → Sensors & data → turn off *Hardware acceleration*, then restart.
4. **CPU temperature shows "—".** It needs LibreHardwareMonitor *and* the PawnIO driver: run the sensor setup again and choose **Set up with driver**.
5. **The log says "401".** HUD Monitor can't read the sensor password. Run the sensor setup again while signed in as the user who uses HUD Monitor.
6. **On-time or cost far too high (the PC sleeps a lot).** Check `hud.log` for the line *event log: … (boot …, off/sleep …, wake …, modern standby …)*. If *off/sleep* and *modern standby* are both 0, Windows isn't logging sleep; HUD Monitor then relies on the sleeps it sees itself (lines starting with *asleep*), which works from 1.9.1 on.
7. **Still stuck.** Open `%APPDATA%\HUD Monitor\hud.log` (tray → *Open log file*). Every start, error and connection problem is written there.

## Build from source

Needs Node.js 20+. The installer also needs NSIS (`makensis`) and bash (Linux, macOS or WSL).

```
npm install
npm start            # run in development
npm test             # unit tests (test/), no Electron needed
npm run dist         # dist\HUD Monitor-win32-x64
npm run installer    # dist\HUD-Monitor-Setup-<version>.exe
```

Translations live in `renderer/lang-*.js`: English text is the key. `npm test` fails if a string in the code has no Persian translation.

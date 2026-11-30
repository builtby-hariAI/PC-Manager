# PC Manager glossary ids

Content for the (i) hover explanations. Source: `glossary.json` in this folder.

Each id maps to `{ term, short, normal, worry, category }`.
- `short`: one sentence, what it is.
- `normal`: what is normal on this PC (temperatures in both °C and °F).
- `worry`: when to worry and what to do, pointing to app buttons by name (Health Check, Repair, Cleanup, Updates panel, Crash Black Box, PC Journal, Benchmark).

Suggested lookup: `glossary[id]`; fall back to hiding the (i) if an id is missing.
Crash codes use lowercase hex ids (`crash.0x1a`, `crash.0xd1`), so lowercase a bugcheck code before looking it up.

Total entries: 274

## Temps (14)

- `cpu.temp`: CPU temperature
- `cpu.temp.ccd`: CPU core-die temperature (CCD)
- `cpu.tjmax`: Tjmax (CPU temperature limit)
- `gpu.temp`: GPU temperature
- `gpu.hotspot`: GPU hotspot
- `gpu.memtemp`: GPU memory temperature
- `mb.temp`: Motherboard temperature
- `chipset.temp`: Chipset temperature
- `vrm.temp`: VRM temperature
- `drive.temp.nvme`: NVMe drive temperature (C:)
- `drive.temp.sata`: SATA SSD temperature ({{GAMES_DRIVE}})
- `ram.temp`: RAM temperature
- `temp.throttle`: Thermal throttling
- `temp.units`: °C and °F

## Fans (8)

- `fan.rpm`: Fan speed (RPM)
- `fan.cpu`: CPU fan
- `fan.gpu`: GPU fans
- `fan.case`: Case fans
- `fan.percent`: Fan duty (%)
- `fan.zero-rpm`: Zero RPM mode
- `fan.curve`: Fan curve
- `fan.stopped`: Fan stopped alert

## Power (13)

- `power.cpu`: CPU power
- `power.gpu`: GPU power
- `power.gpu.limit`: GPU power limit
- `power.total`: Estimated system power
- `volt.12v`: +12 V rail
- `volt.5v`: +5 V rail
- `volt.3v3`: +3.3 V rail
- `volt.vcore`: CPU core voltage (Vcore)
- `volt.soc`: SoC voltage
- `volt.dram`: RAM voltage (VDD)
- `clock.cpu`: CPU clock speed
- `clock.gpu`: GPU clock speed
- `clock.mem`: RAM speed

## Storage (14)

- `drive.c`: C: Main Drive
- `drive.g`: {{GAMES_DRIVE}} games drive
- `drive.space`: Free space
- `drive.nvme`: NVMe
- `drive.sata`: SATA SSD
- `drive.smart`: SMART drive health
- `drive.life`: Drive life remaining
- `drive.tbw`: TBW (total bytes written)
- `drive.poh`: Power-on hours
- `drive.unsafe`: Unsafe shutdowns
- `drive.errors`: Media errors
- `drive.reallocated`: Reallocated sectors
- `drive.trim`: TRIM
- `drive.backup`: Backup

## Performance (13)

- `cpu.load`: CPU load
- `cpu.load.thread`: Per-thread load
- `cpu.cores`: Cores and threads
- `cpu.vcache`: 3D V-Cache
- `gpu.load`: GPU load
- `gpu.vram`: VRAM (video memory)
- `ram.used`: RAM used
- `ram.committed`: Committed memory
- `disk.activity`: Disk activity
- `disk.speed`: Disk read and write speed
- `process.top`: Top processes
- `perf.bottleneck`: Bottleneck
- `perf.idle`: Idle

## Network (9)

- `net.down`: Download speed
- `net.up`: Upload speed
- `net.ping`: Ping (latency)
- `net.packetloss`: Packet loss
- `net.wifi`: Wi-Fi
- `net.signal`: Wi-Fi signal strength
- `net.ethernet`: Ethernet (wired)
- `net.localip`: Local IP address
- `net.vpn`: VPN / Tor

## Windows (12)

- `win.version`: Windows 11 Home 26H2
- `win.update`: Windows Update
- `win.driver`: Driver
- `win.event-viewer`: Event Viewer
- `win.restore-point`: Restore point
- `win.game-mode`: Windows Game Mode
- `win.fast-startup`: Fast Startup
- `win.sleep`: Sleep
- `win.defender`: Microsoft Defender
- `win.uac`: Admin prompt (UAC)
- `win.task-manager`: Task Manager
- `win.safe-mode`: Safe Mode

## Health checks (28)

- `health.status`: Check result (OK / Warning / Problem)
- `health.gpu-temp`: GPU temperature check
- `health.gpu-driver`: GPU driver check
- `health.nvidia-smi`: nvidia-smi check
- `health.cpu-load`: CPU load check
- `health.disk-c`: C: free space check
- `health.disk-g`: {{GAMES_DRIVE}} free space check
- `health.ram`: RAM check
- `health.ai-ports`: AI ports check
- `health.internet`: Internet check
- `health.dns`: DNS check
- `health.pending-reboot`: Pending reboot
- `health.defender-realtime`: Defender real-time protection
- `health.defender-signatures`: Defender signature age
- `health.uptime`: Uptime
- `health.kernel-power-41`: Kernel-Power 41 events
- `health.whea`: WHEA events
- `health.display-4101`: Display driver reset (event 4101)
- `health.app-crash-1000`: App crash (event 1000)
- `health.app-crash-1001`: Error report (event 1001)
- `health.top-processes`: Top processes check
- `health.startup-apps`: Startup apps check
- `health.secure-boot`: Secure Boot
- `health.tpm`: TPM
- `health.refresh-rate`: Refresh rate check
- `health.power-plan`: Power plan check
- `health.smart`: Drive health check
- `health.run`: Run Health Check

## Crashes (21)

- `crash.type.hard-reset`: Hard reset
- `crash.type.bsod`: Blue screen (BSOD)
- `crash.type.tdr`: Driver reset (TDR)
- `crash.type.app`: App crash
- `crash.type.whea`: WHEA hardware error
- `crash.bugcheck`: Bugcheck code
- `crash.minidump`: Minidump
- `crash.0x124`: 0x124 WHEA_UNCORRECTABLE_ERROR
- `crash.0x116`: 0x116 VIDEO_TDR_FAILURE
- `crash.0x117`: 0x117 VIDEO_TDR_TIMEOUT_DETECTED
- `crash.0x1a`: 0x1A MEMORY_MANAGEMENT
- `crash.0x50`: 0x50 PAGE_FAULT_IN_NONPAGED_AREA
- `crash.0x3b`: 0x3B SYSTEM_SERVICE_EXCEPTION
- `crash.0x7e`: 0x7E SYSTEM_THREAD_EXCEPTION_NOT_HANDLED
- `crash.0xd1`: 0xD1 DRIVER_IRQL_NOT_LESS_OR_EQUAL
- `crash.0x133`: 0x133 DPC_WATCHDOG_VIOLATION
- `crash.0x9f`: 0x9F DRIVER_POWER_STATE_FAILURE
- `crash.0xef`: 0xEF CRITICAL_PROCESS_DIED
- `crash.0x139`: 0x139 KERNEL_SECURITY_CHECK_FAILURE
- `crash.0xa`: 0xA IRQL_NOT_LESS_OR_EQUAL
- `crash.0x1e`: 0x1E KMODE_EXCEPTION_NOT_HANDLED

## Gaming (22)

- `game.fps`: FPS (frames per second)
- `game.frametime`: Frame time
- `game.1low`: 1% low FPS
- `game.stutter`: Stutter
- `game.refresh`: Refresh rate (Hz)
- `game.vrr`: VRR (variable refresh rate)
- `game.gsync`: G-SYNC
- `game.vsync`: V-Sync
- `game.hdr`: HDR
- `game.dlss`: DLSS
- `game.framegen`: Frame Generation
- `game.reflex`: NVIDIA Reflex
- `game.vram`: VRAM in games
- `game.shader-cache`: Shader cache
- `game.hags`: HAGS
- `game.rebar`: Resizable BAR
- `game.expo`: EXPO
- `game.xmp`: XMP
- `game.resolution`: Resolution
- `game.overlay`: In-game overlay
- `game.anticheat`: Anti-cheat
- `game.mode`: Game Mode

## AI (31)

- `ai.local`: Local AI
- `ai.ollama`: Ollama
- `ai.qwen3-8b`: Qwen3 8B
- `ai.qwen3-1.7b`: Qwen3 1.7B
- `ai.qwen3-0.6b`: Qwen3 0.6B
- `ai.qwen25-coder`: qwen2.5-coder 1.5B
- `ai.deepseek-r1`: DeepSeek-R1 1.5B
- `ai.qwen25-vl`: Qwen2.5-VL 7B (vision)
- `ai.thinking`: Thinking mode
- `ai.parameters`: Model size (B = billions)
- `ai.tokens`: Tokens
- `ai.context`: Context window
- `ai.quantization`: Quantization (Q4, Q8)
- `ai.vram`: AI and VRAM
- `ai.uncensored`: Uncensored / abliterated models
- `ai.comfyui`: ComfyUI (AI Studio)
- `ai.comfyui.juggernaut`: Juggernaut XL
- `ai.comfyui.illustrious`: Illustrious
- `ai.comfyui.flux`: FLUX schnell
- `ai.comfyui.wan22`: Wan 2.2 5B (video)
- `ai.comfyui.acestep`: ACE-Step (music)
- `ai.prompt`: Prompt
- `ai.negative-prompt`: Negative prompt
- `ai.steps`: Steps
- `ai.seed`: Seed
- `ai.cfg`: CFG scale
- `ai.voicestudio`: Voice Studio
- `ai.kokoro`: Kokoro TTS
- `ai.f5tts`: F5-TTS (voice cloning)
- `ai.whisper`: faster-whisper (speech to text)
- `ai.port`: Port

## Coding (29)

- `dev.vscode`: VS Code
- `dev.continue`: Continue
- `dev.vs2026`: Visual Studio 2026
- `dev.python`: Python
- `dev.uv`: uv
- `dev.venv`: Virtual environment (venv)
- `dev.java`: Java 25
- `dev.maven`: Maven
- `dev.junit`: JUnit
- `dev.msys2`: MSYS2
- `dev.gcc`: gcc / g++
- `dev.gdb`: gdb
- `dev.make`: make
- `dev.cmake`: CMake
- `dev.ninja`: Ninja
- `dev.node`: Node.js
- `dev.npm`: npm
- `dev.r`: R
- `dev.rstudio`: RStudio
- `dev.git`: Git
- `dev.git-commit`: git commit
- `dev.git-push`: git push
- `dev.gh`: GitHub CLI (gh)
- `dev.ssh-key`: SSH key
- `dev.path`: PATH
- `dev.developer-mode`: Developer Mode
- `dev.terminal`: Terminal
- `dev.repo`: Repository (repo)
- `dev.compile`: Compile / build

## Apps (12)

- `app.fancontrol`: FanControl
- `app.segra`: Segra
- `app.medal`: Medal
- `app.obs`: OBS Studio
- `app.nvidia`: NVIDIA app (recorder and drivers)
- `app.instant-replay`: Instant Replay
- `app.tor`: Tor Browser
- `app.signal`: Signal
- `app.obsidian`: Obsidian
- `app.everything`: Everything
- `app.wiztree`: WizTree
- `app.steam`: Steam

## Settings (10)

- `setting.rename`: Rename
- `setting.icon`: Icon
- `setting.accent`: Accent colour
- `setting.note`: Personal note
- `setting.theme`: Theme (light / dark / system)
- `setting.alerts`: Alerts
- `setting.alertThresholds`: Alert levels
- `setting.historyDays`: History days
- `setting.widget`: Widget
- `setting.save`: Save settings

## PC Manager (38)

- `gift.app`: PC Manager
- `gift.info`: Info icon (i)
- `gift.offline`: Offline
- `gift.sensors`: Live sensors
- `gift.history`: Stats history
- `gift.sessions`: Gaming sessions
- `gift.records`: Records
- `gift.blackbox`: Crash Black Box
- `gift.healthcheck`: Health Check
- `gift.benchmark`: Benchmark
- `bench.score`: Benchmark score
- `bench.cpu-single`: CPU single-core score
- `bench.cpu-multi`: CPU multi-core score
- `bench.gpu`: GPU score
- `bench.ram`: Memory score
- `bench.disk`: Drive speed score
- `bench.ai`: AI speed (tokens per second)
- `bench.baseline`: Baseline
- `gift.recap`: Weekly recap
- `gift.journal`: PC Journal
- `gift.updates`: Updates panel
- `updates.windows`: Windows updates
- `updates.gpu`: Graphics driver update
- `updates.apps`: App updates
- `updates.bios`: BIOS update
- `gift.cleanup`: Cleanup panel
- `cleanup.temp`: Temporary files
- `cleanup.recycle`: Recycle Bin
- `cleanup.update-cache`: Windows Update leftovers
- `cleanup.shader`: Shader cache cleanup
- `gift.widget`: Mini widget
- `gift.phone`: Phone pairing
- `gift.settings`: Settings
- `gift.repair`: Repair
- `repair.sfc`: System file check (SFC)
- `repair.dism`: Windows image repair (DISM)
- `repair.network`: Network reset
- `gift.alert`: Alert pop-up

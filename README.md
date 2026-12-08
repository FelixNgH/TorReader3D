<p align="center"><img src="docs/logo.png" alt="TorReader 3D" width="120"></p>
<h1 align="center">TorReader 3D</h1>
<p align="center">
  <a href="https://github.com/FelixNgH/TorReader3D/releases/latest"><img src="https://raw.githubusercontent.com/FelixNgH/TorReader3D/badges/release.svg" alt="Release"></a>
  <a href="https://github.com/FelixNgH/TorReader3D/releases"><img src="https://raw.githubusercontent.com/FelixNgH/TorReader3D/badges/downloads.svg" alt="Downloads"></a>
  <img src="https://img.shields.io/badge/platform-Windows-blue" alt="Platform">
  <a href="https://discord.gg/GMQYM59rAt"><img src="https://img.shields.io/badge/Discord-join-5865F2" alt="Discord"></a>
</p>

A lightweight 3D viewer for architects and engineers. Open SketchUp, GLB and IFC models, orbit smoothly, measure with point snapping and read element properties — free, no account.

![TorReader 3D](docs/screenshot.png)

- **Open SKP, GLB and IFC** (IFC2x3 / IFC4) — click an element to see its properties; model tree by storey.
- **Convert OBJ, FBX, DAE and STL** to GLB.
- **Smooth navigation** that stays light on ordinary laptops.
- **Measure** distance, edge length, area and angle with point snapping.
- **Section, hide, isolate**, export GLB,screenshots and export them to Autocad DXF.
- **Large IFC models** (1 GB tested) — converted once and cached, so they reopen fast.
- **Elevations** — generate building elevations and export them to AutoCad DXF.

## Download
Get `TorReader3D-0.2.4-portable-win64.zip` from [Releases](https://github.com/FelixNgH/TorReader3D/releases/latest) or [torreader.cloud](https://torreader.cloud), unzip and run `TorReader 3D.exe` — no install. Windows 10/11, 64-bit.

## Source code
This repository publishes the application shell: the viewer UI (`viewer/`) and the Tauri desktop
wrapper (`app-tauri/`), MIT licensed ([LICENSE](LICENSE)). The IFC-to-GLB converter, the elevation
generator and the SketchUp model processor are closed, so the source does not build on its own —
use the free binaries from [Releases](https://github.com/FelixNgH/TorReader3D/releases/latest).
Third-party components: three.js (MIT), web-ifc (MPL-2.0) — see `viewer/vendor/` and `app-tauri/src-tauri/THIRD-PARTY-NOTICES.txt`.

## Feedback
[TorReader Discord](https://discord.gg/GMQYM59rAt) → **#feedback-3d**.

By **Felix Nguyen Huy ([@FelixNgH](https://github.com/FelixNgH))** · [torreader.cloud](https://torreader.cloud) · © 2026 Torreader.cloud

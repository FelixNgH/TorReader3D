@echo off
setlocal
cd /d "%~dp0src-tauri"
set LANG=C.UTF-8
set LD_LIBRARY_PATH=
set CARGO_NET_OFFLINE=true
echo === SkpViewer Windows build (offline) ===
echo CWD: %CD%
echo.
cargo build --release --offline --target-dir C:\build\skpv-target
if errorlevel 1 (
  echo.
  echo BUILD FAILED
  pause
  exit /b 1
)
echo.
echo Copying exe...
copy /Y "C:\build\skpv-target\release\skpviewer.exe" "C:\build\SkpViewer.exe" >nul
if errorlevel 1 (
  echo COPY FAILED
  pause
  exit /b 1
)
echo.
echo === DONE ===
echo C:\build\SkpViewer.exe is updated.
echo.
pause

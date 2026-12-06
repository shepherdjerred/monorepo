@echo off
rem Runs the Windows update script from PowerShell, fish, or cmd.
rem Prefer the WinGet-mirrored ~/.local/bin/bun.exe over mise's bun shim so
rem `winget upgrade jdx.mise` does not hit a file lock on mise while running.
setlocal
set "BUN_EXE=%USERPROFILE%\.local\bin\bun.exe"
if exist "%BUN_EXE%" (
  "%BUN_EXE%" "%USERPROFILE%\bin\update.ts" %*
) else (
  bun "%USERPROFILE%\bin\update.ts" %*
)

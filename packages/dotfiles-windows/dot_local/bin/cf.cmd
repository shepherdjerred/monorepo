@echo off
rem Windows counterpart of packages/dotfiles/dot_local/bin/executable_cf.
rem Runs the pinned binary from the locked ~/.local/share/cli-tools Bun project
rem so fresh machines get the exact lockfile-verified version without exposing
rem a global CLOUDFLARE_API_TOKEN to `tofu apply`.
setlocal
set "CF_BIN=%USERPROFILE%\.local\share\cli-tools\node_modules\.bin\cf.exe"

if "%~1"=="--version" goto :run_unauth
if "%~1"=="--help" goto :run_unauth
if "%~1"=="-h" goto :run_unauth

if "%CF_API_TOKEN%"=="" (
  >&2 echo cf: CF_API_TOKEN is unset; run through toolkit or export CF_API_TOKEN from 1Password
  exit /b 1
)

if not exist "%CF_BIN%" (
  >&2 echo cf: %CF_BIN% is missing; run `chezmoi apply` to install locked cli-tools
  exit /b 1
)

set "CLOUDFLARE_API_TOKEN=%CF_API_TOKEN%"
"%CF_BIN%" %*
exit /b %ERRORLEVEL%

:run_unauth
if not exist "%CF_BIN%" (
  >&2 echo cf: %CF_BIN% is missing; run `chezmoi apply` to install locked cli-tools
  exit /b 1
)
"%CF_BIN%" %*
exit /b %ERRORLEVEL%

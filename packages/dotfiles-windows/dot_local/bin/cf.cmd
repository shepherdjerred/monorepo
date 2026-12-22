@echo off
rem Windows counterpart of packages/dotfiles/dot_local/bin/executable_cf.
rem Pinned here and invoked via `bun x` so fresh machines get the exact version
rem without exposing a global CLOUDFLARE_API_TOKEN to `tofu apply`.
rem renovate: datasource=npm depName=cf
setlocal
set "CF_VERSION=0.15.0"
set "BUN_EXE=%~dp0bun.exe"
if not exist "%BUN_EXE%" set "BUN_EXE=bun"

if "%~1"=="--version" goto :run_unauth
if "%~1"=="--help" goto :run_unauth
if "%~1"=="-h" goto :run_unauth

if "%CF_API_TOKEN%"=="" (
  >&2 echo cf: CF_API_TOKEN is unset; run through toolkit or export CF_API_TOKEN from 1Password
  exit /b 1
)

set "CLOUDFLARE_API_TOKEN=%CF_API_TOKEN%"
"%BUN_EXE%" x "cf@%CF_VERSION%" %*
exit /b %ERRORLEVEL%

:run_unauth
"%BUN_EXE%" x "cf@%CF_VERSION%" %*
exit /b %ERRORLEVEL%

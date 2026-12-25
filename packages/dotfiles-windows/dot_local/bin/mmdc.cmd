@echo off
rem Windows counterpart of mmdc, running a pinned mermaid-cli release via `bun x`.
rem Skip Puppeteer's bundled Chromium download because ~/.config/mermaid/puppeteer.json
rem points at the system Chrome installation.
setlocal
rem renovate: datasource=npm depName=@mermaid-js/mermaid-cli
set "MMDC_VERSION=12.2.0"
set "PUPPETEER_SKIP_DOWNLOAD=true"
set "PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true"
set "BUN_EXE=%~dp0bun.exe"
if not exist "%BUN_EXE%" set "BUN_EXE=bun"
"%BUN_EXE%" x "@mermaid-js/mermaid-cli@%MMDC_VERSION%" %*
exit /b %ERRORLEVEL%

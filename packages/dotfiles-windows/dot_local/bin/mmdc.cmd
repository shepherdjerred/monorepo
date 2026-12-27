@echo off
rem Windows counterpart of mmdc, running the pinned mermaid-cli binary from the
rem locked ~/.local/share/cli-tools Bun project.
rem Skip Puppeteer's bundled Chromium download because ~/.config/mermaid/puppeteer.json
rem points at the system Chrome installation.
setlocal
set "PUPPETEER_SKIP_DOWNLOAD=true"
set "PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true"
set "MMDC_BIN=%USERPROFILE%\.local\share\cli-tools\node_modules\.bin\mmdc.exe"
if not exist "%MMDC_BIN%" (
  >&2 echo mmdc: %MMDC_BIN% is missing; run `chezmoi apply` to install locked cli-tools
  exit /b 1
)
"%MMDC_BIN%" %*
exit /b %ERRORLEVEL%

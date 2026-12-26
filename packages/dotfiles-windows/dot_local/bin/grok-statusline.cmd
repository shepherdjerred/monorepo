@if exist "%~dp0agent-statusline.exe" ("%~dp0agent-statusline.exe" grok) else (bun.exe "%~dp0..\share\agent-statusline.mjs" grok)

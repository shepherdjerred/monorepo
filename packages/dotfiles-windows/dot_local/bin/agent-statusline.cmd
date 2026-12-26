@if exist "%~dp0agent-statusline.exe" ("%~dp0agent-statusline.exe" %*) else (bun.exe "%~dp0..\share\agent-statusline.mjs" %*)

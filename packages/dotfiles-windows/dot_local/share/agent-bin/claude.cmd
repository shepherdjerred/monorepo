@echo off
rem claude through llm-proxy for cmd.exe, `pwsh -NoProfile`, and their children
rem (see agent-exec.cmd).
setlocal
set "_AGENT_SHIM_CLI=claude"
call :locate
"%_AGENT_SHIM_DIR%agent-exec.cmd" %*

rem %~dp0 is wrong at the top level when the shim is started as a quoted name.
:locate
set "_AGENT_SHIM_DIR=%~dp0"
exit /b 0

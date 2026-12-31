@echo off
rem Shared runner for the coding-agent PATH shims in this directory. Each
rem sibling (claude.cmd, codex.cmd, agy.cmd, grok.cmd, agent.cmd, muse.cmd) sets
rem _AGENT_SHIM_CLI and chains here, so the arguments stay exactly as typed.
rem
rem When llm-proxy is enabled this applies the variables printed by
rem `toolkit llm proxy env --format cmd`, then starts the real CLI: the next one
rem on PATH outside this directory, so a shim never runs itself. Programs that
rem start `claude.exe` without a shell skip PATHEXT and therefore skip this.
rem
rem The final command must not use `call`, which parses arguments a second time
rem and changes any `^` or `%%` in a prompt.
setlocal EnableExtensions DisableDelayedExpansion

if not defined _AGENT_SHIM_CLI (
  >&2 echo agent-exec.cmd: _AGENT_SHIM_CLI is unset
  exit /b 2
)

rem `where NAME` searches the current directory first, so a claude.cmd in a cloned
rem repository would run. `where $VAR:NAME` searches only the directories in VAR.
rem Empty and relative PATH entries also mean the current directory, so VAR holds
rem just the absolute ones.
set "_AGENT_SHIM_PATH="
set "_AGENT_SHIM_ENTRY=%PATH:"=%"
for %%D in ("%_AGENT_SHIM_ENTRY:;=" "%") do (
  set "_AGENT_SHIM_ENTRY=%%~D"
  call :keep_absolute
)

rem npm-style installs also ship an extensionless sh script, which cmd cannot
rem run, so only executable extensions count.
set "_AGENT_SHIM_REAL="
set "_AGENT_SHIM_EXT="
for /f "delims=" %%P in ('%SystemRoot%\System32\where.exe $_AGENT_SHIM_PATH:%_AGENT_SHIM_CLI% 2^>nul') do (
  if not defined _AGENT_SHIM_REAL if /i not "%%~dpP"=="%~dp0" (
    for %%X in (.exe .com .cmd .bat) do if /i "%%~xP"=="%%X" (
      set "_AGENT_SHIM_REAL=%%P"
      set "_AGENT_SHIM_EXT=%%X"
    )
  )
)
if not defined _AGENT_SHIM_REAL (
  >&2 echo %_AGENT_SHIM_CLI% is not installed or not on PATH ^(outside %~dp0^)
  exit /b 127
)

set "_AGENT_SHIM_DIRECT_FLAGS="
if "%NO_GATEWAY%"=="1" (
  for %%V in (HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY) do set "%%V="
  if /i "%_AGENT_SHIM_CLI%"=="grok" set _AGENT_SHIM_DIRECT_FLAGS=--leader-socket "%USERPROFILE%\.grok\leader-no-gateway.sock"
  if /i "%_AGENT_SHIM_CLI%"=="agent" set _AGENT_SHIM_DIRECT_FLAGS=--leader-socket "%USERPROFILE%\.grok\leader-no-gateway.sock"
  goto :run
)
if not defined LLM_GATEWAY_PROXY_URL if not exist "%USERPROFILE%\.toolkit\llm-gateway\config.json" goto :run

set "_AGENT_SHIM_TOOLKIT=%USERPROFILE%\.local\bin\toolkit.exe"
if exist "%_AGENT_SHIM_TOOLKIT%" goto :proxy
set "_AGENT_SHIM_TOOLKIT="
for /f "delims=" %%T in ('%SystemRoot%\System32\where.exe $_AGENT_SHIM_PATH:toolkit.exe 2^>nul') do (
  if not defined _AGENT_SHIM_TOOLKIT set "_AGENT_SHIM_TOOLKIT=%%T"
)
if not defined _AGENT_SHIM_TOOLKIT goto :run

:proxy
set "_AGENT_SHIM_ARGS="
if defined AGENT_LAUNCH_ID set "_AGENT_SHIM_ARGS=%_AGENT_SHIM_ARGS% --launch-id "%AGENT_LAUNCH_ID%""
if defined HC_TERMINAL_ID set "_AGENT_SHIM_ARGS=%_AGENT_SHIM_ARGS% --terminal-id "%HC_TERMINAL_ID%""

rem for /f hides the exit code, so a trailing marker proves toolkit succeeded.
rem A failure stops the launch instead of silently bypassing the proxy.
set "_AGENT_SHIM_OK="
for /f "usebackq tokens=1,* delims==" %%A in (`""%_AGENT_SHIM_TOOLKIT%" llm proxy env %_AGENT_SHIM_CLI% --format cmd%_AGENT_SHIM_ARGS% && echo __PROXY_OK__"`) do (
  if "%%A"=="__PROXY_OK__" (
    set "_AGENT_SHIM_OK=1"
  ) else (
    set "%%A=%%B"
  )
)
if not defined _AGENT_SHIM_OK exit /b 1

:run
set "_AGENT_SHIM_CLI="
set "_AGENT_SHIM_DIR="
set "_AGENT_SHIM_TOOLKIT="
set "_AGENT_SHIM_ARGS="
set "_AGENT_SHIM_OK="
set "_AGENT_SHIM_PATH="
set "_AGENT_SHIM_ENTRY="
if "%_AGENT_SHIM_EXT%"==".cmd" goto :run_batch
if "%_AGENT_SHIM_EXT%"==".bat" goto :run_batch
"%_AGENT_SHIM_REAL%" %_AGENT_SHIM_DIRECT_FLAGS% %*
exit /b %ERRORLEVEL%

:run_batch
"%_AGENT_SHIM_REAL%" %_AGENT_SHIM_DIRECT_FLAGS% %*
exit /b %ERRORLEVEL%

:keep_absolute
if not defined _AGENT_SHIM_ENTRY exit /b 0
if "%_AGENT_SHIM_ENTRY:~1,2%"==":\" goto :keep
if "%_AGENT_SHIM_ENTRY:~1,2%"==":/" goto :keep
if "%_AGENT_SHIM_ENTRY:~0,2%"=="\\" goto :keep
exit /b 0
:keep
set "_AGENT_SHIM_PATH=%_AGENT_SHIM_PATH%%_AGENT_SHIM_ENTRY%;"
exit /b 0

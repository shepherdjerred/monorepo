@echo off
rem Runs Git for Windows Bash explicitly so callers never hit WSL's system32\bash.exe.
setlocal
set "GIT_BASH=C:\Program Files\Git\bin\bash.exe"
if not exist "%GIT_BASH%" (
  >&2 echo git-bash: "%GIT_BASH%" not found; install Git.Git via winget
  exit /b 127
)
"%GIT_BASH%" %*
exit /b %ERRORLEVEL%

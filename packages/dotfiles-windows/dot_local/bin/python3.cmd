@echo off
rem Resolves a real Windows python.exe so Microsoft Store's WindowsApps\python3.exe
rem exit-49 stub never intercepts `python3`.
setlocal

for /f "delims=" %%D in ('dir /b /ad /o-n "%LOCALAPPDATA%\Programs\Python\Python*" 2^>nul') do (
  if exist "%LOCALAPPDATA%\Programs\Python\%%D\python.exe" (
    set "PYTHON_EXE=%LOCALAPPDATA%\Programs\Python\%%D\python.exe"
    goto :found
  )
)

for /f "delims=" %%P in ('where python 2^>nul') do (
  echo "%%P" | findstr /i /c:"\WindowsApps\python.exe" >nul 2>&1
  if errorlevel 1 (
    set "PYTHON_EXE=%%P"
    goto :found
  )
)

>&2 echo python3: no real python.exe found ^(checked %%LOCALAPPDATA%%\Programs\Python and PATH excluding WindowsApps^)
exit /b 127

:found
"%PYTHON_EXE%" %*
exit /b %ERRORLEVEL%

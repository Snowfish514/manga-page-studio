@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  node "%~dp0server.cjs"
  if %errorlevel%==0 goto :eof
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" "http://127.0.0.1:4173/"
  python -m http.server 4173 --bind 127.0.0.1
  goto :eof
)
echo [Hint] Node.js or Python not found; opening index.html directly.
start "" "%~dp0index.html"

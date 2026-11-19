@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set PORT=8765

echo.
echo ============================================
echo   AI 学习站
echo   地址: http://localhost:%PORT%/web/index.html
echo   关闭此窗口即停止服务
echo ============================================
echo.

where python >nul 2>nul
if %errorlevel%==0 (
  echo 使用 Python 启动...
  timeout /t 1 >nul
  start "" "http://localhost:%PORT%/web/index.html"
  python -m http.server %PORT%
  goto :eof
)

where npx >nul 2>nul
if %errorlevel%==0 (
  echo 使用 Node (npx http-server) 启动...
  timeout /t 1 >nul
  start "" "http://localhost:%PORT%/web/index.html"
  npx --yes http-server . -p %PORT% -c-1
  goto :eof
)

echo 没有找到 Python 或 Node.js，无法启动本地服务。
echo 你可以直接用编辑器阅读各章 md 文件。
pause

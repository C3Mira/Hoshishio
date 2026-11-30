@echo off
chcp 65001 > nul
cd /d "%~dp0"
echo.
echo   正在启动「星汐学园 · Hoshishio Studio」...
echo   （这个窗口不要关，关了服务和 AI 就停了）
echo.
echo   浏览器打开  http://127.0.0.1:3000
echo.
node server/index.js
echo.
echo   服务已停止。按任意键关闭窗口。
pause > nul

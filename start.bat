@echo off
setlocal EnableExtensions
title AeroScope ADS-B Radar
cd /d "%~dp0"

echo.
echo  ============================================================
echo    AeroScope ADS-B Radar  -  rtl1090 BaseStation Web 雷达
echo  ============================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo  [错误] 未找到 Node.js，请先安装 Node.js 20 或更高版本： https://nodejs.org/
  echo.
  pause
  exit /b 1
)

rem ---- 数据源与 Web 端口：命令行参数优先，否则交互输入（直接回车使用默认值） ----
rem 用法: start.bat [数据源地址] [数据源端口] [Web端口]
set "RTL1090_HOST=127.0.0.1"
set "RTL1090_PORT=30003"
set "PORT=8090"

if "%~1"=="" (
  set /p "RTL1090_HOST=  数据源地址 [127.0.0.1]: "
  set /p "RTL1090_PORT=  数据源端口 [30003]: "
  set /p "PORT=          Web页面端口 [8090]: "
) else (
  set "RTL1090_HOST=%~1"
  if not "%~2"=="" set "RTL1090_PORT=%~2"
  if not "%~3"=="" set "PORT=%~3"
)

if not exist "node_modules\express" (
  echo.
  echo  [安装] 首次运行，正在安装依赖...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo  [错误] 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo.
  echo  [构建] 正在构建前端页面...
  call npm run build
  if errorlevel 1 (
    echo  [错误] 前端构建失败。
    pause
    exit /b 1
  )
)

echo.
echo  [启动] 数据源: %RTL1090_HOST%:%RTL1090_PORT%   Web 页面: http://127.0.0.1:%PORT%
echo.

node server/index.js --open

echo.
echo  服务已退出。
pause

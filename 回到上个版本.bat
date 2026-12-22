@echo off
chcp 65001 >nul
rem git replaces or deletes this file while it runs, so run from a copy in TEMP (no "call": never come back here).
rem Keep everything above :run ASCII: with code page 65001 "goto" can land in the middle of a Chinese line.
if /i "%~nx0"=="board-rollback-run.bat" goto run
cd /d "%~dp0"
copy /y "%~f0" "%TEMP%\board-rollback-run.bat" >nul
if errorlevel 1 goto run
"%TEMP%\board-rollback-run.bat" %*
:run
title 回到上个版本
where node >nul 2>nul
if errorlevel 1 (
  echo 没有找到 Node.js，请先安装 https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)
node scripts\rollback.mjs %*
if errorlevel 1 pause

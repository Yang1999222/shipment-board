@echo off
chcp 65001 >nul
rem 升级 / 回退会用 git 替换甚至删除这个文件本身，而 cmd 运行中会回头重新读它。
rem 所以先把自己复制到临时文件夹，从副本接着运行（不用 call：原文件就此不再被读取）。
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

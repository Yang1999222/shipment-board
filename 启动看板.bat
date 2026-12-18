@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 物流看板
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo 没有找到 Node.js。
  echo 请先安装 Node.js（选 LTS 版本），装好后再双击这个文件。
  echo 正在打开下载页面……
  start "" https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)
node scripts\launch.mjs %*
if errorlevel 1 pause

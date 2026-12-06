@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Berserk Market — локальный сервер

set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
)
if "%NODE_EXE%"=="node" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo Node.js не найден. Установи Node.js LTS: https://nodejs.org/en/download/
    echo После установки закрой и заново открой это окно.
    pause
    exit /b 1
  )
)

"%NODE_EXE%" -e "const v=process.versions.node.split('.').map(Number); if(v[0]<22 || (v[0]===22 && v[1]<16)){console.error('Нужен Node.js 22.16.0 или новее. Текущая версия: '+process.version);process.exit(1)}"
if errorlevel 1 (
  echo Обнови Node.js и повтори запуск.
  pause
  exit /b 1
)

if not exist ".env" (
  echo Не найден файл .env. Создай его на основе .env.example и заполни OWNER_EMAIL и OWNER_PASSWORD.
  pause
  exit /b 1
)

echo.
echo Berserk Market — локальный запуск
"%NODE_EXE%" -v
echo.
echo Открывай сайт: http://localhost:3000
echo Сервер доступен только на этом ноутбуке.
echo Не закрывай это окно, пока пользуешься сайтом.
echo Для остановки нажми Ctrl+C.
echo.
"%NODE_EXE%" server.js

echo.
echo Сервер остановлен.
pause

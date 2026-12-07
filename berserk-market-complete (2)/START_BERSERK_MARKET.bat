@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Berserk Market

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js не найден. Установи Node.js 22.16.0 или новее: https://nodejs.org/
  pause
  exit /b 1
)

node -e "const v=process.versions.node.split('.').map(Number); if(v[0]<22 || (v[0]===22 && v[1]<16)){console.error('Нужен Node.js 22.16.0 или новее. Текущая версия: '+process.version);process.exit(1)}"
if errorlevel 1 (
  echo Обнови Node.js и повтори запуск.
  pause
  exit /b 1
)

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo Создан файл .env. Сейчас открою его в Блокноте.
  echo Заполни OWNER_EMAIL, OWNER_PASSWORD и TOTP_ENCRYPTION_KEY.
  echo Команда генерации ключа:
  echo node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
  start "" notepad ".env"
  echo Сохрани .env, закрой Блокнот и снова запусти этот файл.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Установка зависимостей. Это выполняется только при первой установке.
  call npm install
  if errorlevel 1 (
    echo Не удалось установить зависимости. Проверь интернет и повтори запуск.
    pause
    exit /b 1
  )
)

echo.
echo Berserk Market запускается...
echo Адрес: http://localhost:3000
echo Не закрывай это окно, пока пользуешься сайтом.
echo Для остановки нажми Ctrl+C.
echo.
call npm start
echo.
echo Сервер остановлен.
pause
endlocal

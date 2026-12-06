@echo off
chcp 65001 >nul
setlocal

rem Full backup of the Berserk Market project folder.
rem Run this file only after stopping the Node.js server.

set "SOURCE=%~dp0"
for %%I in ("%SOURCE%..") do set "PARENT=%%~fI"
for /f %%I in ('powershell -NoProfile -Command "Get-Date -Format yyyy-MM-dd_HH-mm-ss"') do set "STAMP=%%I"
set "DEST=%PARENT%\berserk-market-BACKUP-%STAMP%"

echo.
echo Berserk Market - full backup
echo Source:      %SOURCE%
echo Destination: %DEST%
echo.
robocopy "%SOURCE%" "%DEST%" /E /COPY:DAT /R:1 /W:1 /XJ
set "RC=%ERRORLEVEL%"
echo.
if %RC% GEQ 8 (
  echo BACKUP FAILED. Robocopy exit code: %RC%
) else (
  echo Backup completed. Robocopy exit code: %RC%
  echo Check the summary above for the copied files and any failures.
)
echo.
pause
endlocal

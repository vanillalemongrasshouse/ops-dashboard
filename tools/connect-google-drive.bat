@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist rclone.exe (
  echo [!] Put this file in the same folder as rclone.exe
  pause
  exit /b
)
echo Own Google Client ID? (leave empty and press Enter to use rclone default)
set "CID="
set /p CID=Client ID: 
if "%CID%"=="" (
  rclone.exe authorize "drive"
) else (
  set "CSEC="
  set /p CSEC=Client secret: 
  call rclone.exe authorize "drive" "%CID%" "%CSEC%"
)
echo.
echo Copy the line that starts with {"access_token" and paste it into the dashboard.
pause

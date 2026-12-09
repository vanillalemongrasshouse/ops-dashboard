@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist rclone.exe goto nofile
echo Own Google Client ID? (leave empty and press Enter to use rclone default)
set "CID="
set "CSEC="
set /p CID=Client ID: 
if "%CID%"=="" goto def
set /p CSEC=Client secret: 
rclone.exe authorize "drive" "%CID%" "%CSEC%"
goto done
:def
rclone.exe authorize "drive"
:done
echo.
echo Copy the line that starts with {"access_token" and paste it into the dashboard.
pause
exit /b
:nofile
echo [!] Put this file in the same folder as rclone.exe
pause

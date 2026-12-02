@echo off
setlocal
cd /d "%~dp0"
if not exist "ListingFoundry.exe" (
  echo ListingFoundry.exe was not found.
  echo Please extract the whole zip package and run this file again.
  pause
  exit /b 1
)
start "" "ListingFoundry.exe"

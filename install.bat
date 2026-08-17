@echo off
chcp 65001 >nul
rem Standard ToolKit install entry (Windows). Real logic: stk-install.py
rem Usage: install.bat [--runtime <dsh-runtime>] [--mode auto|manual]
python "%~dp0stk-install.py" %*
exit /b %errorlevel%

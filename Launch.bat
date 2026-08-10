@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
for %%I in ("%SCRIPT_DIR%..\..") do set "COMFYUI_ROOT=%%~fI"

set "PORTABLE_PY=%COMFYUI_ROOT%\..\python_embeded\python.exe"
set "VENV_PY=%COMFYUI_ROOT%\.venv\Scripts\python.exe"
set "PYTHON_EXE="

if defined COMFYUI_PYTHON if exist "%COMFYUI_PYTHON%" set "PYTHON_EXE=%COMFYUI_PYTHON%"
if not defined PYTHON_EXE if exist "%PORTABLE_PY%" set "PYTHON_EXE=%PORTABLE_PY%"
if not defined PYTHON_EXE if exist "%VENV_PY%" set "PYTHON_EXE=%VENV_PY%"
if not defined PYTHON_EXE set "PYTHON_EXE=python"

"%PYTHON_EXE%" -s "%SCRIPT_DIR%comfy_gallery.py" --comfyui-path "%COMFYUI_ROOT%" --host 127.0.0.1 --port 8190 %*

endlocal

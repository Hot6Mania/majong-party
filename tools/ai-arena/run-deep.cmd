@echo off
setlocal enabledelayedexpansion

REM 작연(雀宴) 고급 이상 9종 MCR AI 로컬 아레나 — Windows CMD 즉시 실행 런처
REM 기본 실행: Deep (총 10,656국) · Stage 2 1:3 양방향 복식 · 물리 코어 병렬
REM
REM 예시:
REM   tools\ai-arena\run-deep.cmd                      (Deep 1:3 본 실행, 10,656국 · 약 30분)
REM   tools\ai-arena\run-deep.cmd --preset standard    (Standard 1:3 실행, 4,320국 · 약 12분)
REM   tools\ai-arena\run-deep.cmd --preset quick       (빠른 검증, 1,080국 · 약 3분)
REM   tools\ai-arena\run-deep.cmd --resume latest      (중단 후 이어달리기)
REM   tools\ai-arena\run-deep.cmd --workers 10         (워커 수 조정)

chcp 65001 >nul 2>&1
set "SCRIPT_DIR=%~dp0"
if "%SCRIPT_DIR:~-1%"=="\" set "SCRIPT_DIR=%SCRIPT_DIR:~0,-1%"
set "DEPS_DIR=%SCRIPT_DIR%\.deps-win32"

where node >nul 2>&1
if errorlevel 1 (
  echo [오류] node를 찾을 수 없습니다. Windows용 Node.js 22.6 이상(권장 24.x)을 설치해 주세요.
  exit /b 1
)

for /f "delims=." %%v in ('node -p "process.versions.node"') do set "NODE_MAJOR=%%v"
if %NODE_MAJOR% LSS 22 (
  echo [오류] Node.js 22.6 이상이 필요합니다.
  exit /b 1
)

if not exist "%DEPS_DIR%\node_modules\onnxruntime-node" (
  echo [초기 설정] Windows 전용 onnxruntime-node 설치 중 (%DEPS_DIR%)...
  if not exist "%DEPS_DIR%" mkdir "%DEPS_DIR%"
  if not exist "%DEPS_DIR%\package.json" (
    echo {"name":"jakyeon-arena-deps-win32","private":true}> "%DEPS_DIR%\package.json"
  )
  call npm --prefix "%DEPS_DIR%" install --no-audit --no-fund onnxruntime-node
  if errorlevel 1 (
    echo [오류] onnxruntime-node 설치에 실패했습니다.
    exit /b 1
  )
)

set "NODE_PATH=%DEPS_DIR%\node_modules"
set "NODE_NO_WARNINGS=1"
node --experimental-transform-types "%SCRIPT_DIR%\src\runArena.ts" --preset deep --h2h 1v3 %*
endlocal

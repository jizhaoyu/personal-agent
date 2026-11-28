@echo off
chcp 65001 >nul
title 启动 Looma 客户跟进伴侣
cd /d "%~dp0"

echo ===================================================
echo     正在启动 Looma 客户跟进伴侣...
echo ===================================================

where node >nul 2>nul
if errorlevel 1 (
    echo 未检测到 Node.js，请先安装 Node.js 22+ 后重试。
    pause
    exit /b 1
)

if not exist "node_modules\typescript" goto :install_deps
if not exist "node_modules\electron" goto :install_deps
if not exist "node_modules\better-sqlite3" goto :install_deps
goto :check_sqlite

:install_deps
echo 正在安装锁定版本的依赖...
call npm ci
if errorlevel 1 (
    echo 依赖安装失败，启动已取消。
    pause
    exit /b 1
)

:check_sqlite
call node scripts/check-sqlite.cjs >nul 2>nul
if errorlevel 1 (
    echo 正在修复 SQLite 原生运行绑定...
    call npm run prepare:sqlite
    if errorlevel 1 (
        echo SQLite 原生绑定准备失败，启动已取消。
        pause
        exit /b 1
    )
    call node scripts/check-sqlite.cjs >nul 2>nul
    if errorlevel 1 (
        echo SQLite 兼容自检未通过，启动已取消。
        pause
        exit /b 1
    )
)

set "FORCE_REBUILD=0"
if /i "%~1"=="--rebuild" set "FORCE_REBUILD=1"
if /i "%~1"=="-r" set "FORCE_REBUILD=1"

if "%FORCE_REBUILD%"=="1" (
    echo 正在按请求重新构建当前代码...
    goto :run_build
)

call node scripts/build-info.cjs --check >nul 2>nul
if not errorlevel 1 (
    echo 构建产物已是最新，跳过重复编译（如需强制重编请传 --rebuild）。
    goto :launch_app
)

echo 检测到源码或构建产物变化，正在验证并构建当前代码...

:run_build
call npm run build
if errorlevel 1 (
    echo 构建失败，未启动旧版本。
    pause
    exit /b 1
)

:launch_app
echo 伴侣悬浮窗即将出现在屏幕右侧...
call npm run start
if errorlevel 1 (
    echo 应用异常退出，请查看上方日志。
    pause
    exit /b 1
)

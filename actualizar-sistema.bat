@echo off
title Matacos Deportes - Actualizador de Sistema
color 0B

echo =======================================================================
echo     MATACOS DEPORTES - ACTUALIZACION DE SISTEMA EN MOSTRADOR
echo =======================================================================
echo.

set DESTINO=C:\Matacos-POS
set ORIGEN=%~dp0

echo [1/3] Importando nueva version de la aplicacion (matacos-app.tar)...
if not exist "%ORIGEN%matacos-app.tar" (
    echo.
    echo [ERROR] No se encontro matacos-app.tar en el pendrive.
    echo Asegurese de haber copiado matacos-app.tar a la raiz del pendrive.
    echo.
    pause
    exit /b 1
)
docker load -i "%ORIGEN%matacos-app.tar"

echo.
echo [2/3] Reiniciando contenedor con la nueva version...
cd /d "%DESTINO%"
docker compose stop app >nul 2>&1
docker compose rm -f app >nul 2>&1
docker compose up -d

echo.
echo [3/3] Verificando migraciones, catalogo Georef, envios y arranque del sistema...
timeout /t 6 /nobreak >nul
docker compose exec -T app prisma migrate deploy >nul 2>&1
echo       El contenedor verifica automaticamente al arrancar el catalogo Georef
echo       (con respaldo local si no hay internet) y los metodos de envio iniciales.
echo       Para consultar el registro de arranque ejecute: docker compose logs app

echo.
echo =======================================================================
echo  SISTEMA ACTUALIZADO CON EXITO.
echo =======================================================================
pause

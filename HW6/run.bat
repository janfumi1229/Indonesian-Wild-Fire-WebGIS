@echo off
cd /d "%~dp0"
docker build -t hw6-webgis image/
rem image\src is mounted on /app, so edited files show up after a browser refresh
docker run -it --rm --name hw6-webgis -p 8080:80 -v "%~dp0image\src:/app" hw6-webgis

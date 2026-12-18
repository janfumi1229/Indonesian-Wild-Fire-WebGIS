@echo off
set PYTHONIOENCODING=utf-8
"C:\Program Files\QGIS 3.40.10\bin\python-qgis-ltr.bat" "%~dp0prepare_data.py" "%~dp0..\Data" "%USERPROFILE%\Documents\kalimantan_provinces.geojson" %*

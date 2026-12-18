#!/bin/bash
set -e
cd "$(dirname "$0")"
# stop Git Bash from rewriting the container path
export MSYS_NO_PATHCONV=1

docker build -t hw6-webgis image/
# image/src is mounted on /app, so edited files show up after a browser refresh
docker run \
    -it --rm \
    --name hw6-webgis \
    -p 8080:80 \
    -v "$(pwd -W 2>/dev/null || pwd)/image/src:/app" \
    hw6-webgis

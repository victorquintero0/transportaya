#!/usr/bin/env bash
# Prepara los datos del motor de rutas (OSRM) para la demostracion: baja el mapa de Colombia de OpenStreetMap y lo
# convierte al formato que usa OSRM. Se corre UNA vez (y de vez en cuando para actualizar el mapa).
#
#   ./osrm/preparar.sh
#
# Necesita Docker, ~3 GB de disco y, mientras procesa, unos 4-6 GB de memoria libre (Colombia completa). Tarda
# entre 10 y 30 minutos segun el servidor. Para una zona mas chica, baja otro extracto y pasalo en MAPA_URL.
set -euo pipefail

IMAGEN="${OSRM_IMAGEN:-ghcr.io/project-osrm/osrm-backend:v5.27.1}"
MAPA_URL="${MAPA_URL:-https://download.geofabrik.de/south-america/colombia-latest.osm.pbf}"
VOLUMEN="transportaya-osrm-datos"

docker volume create "$VOLUMEN" > /dev/null

echo "==> Bajando el mapa: $MAPA_URL"
docker run --rm -v "$VOLUMEN":/data alpine:3.20 \
  sh -c "wget -q --show-progress -O /data/mapa.osm.pbf '$MAPA_URL'"

echo "==> Extrayendo la red de calles para carros (osrm-extract)"
docker run --rm -v "$VOLUMEN":/data "$IMAGEN" osrm-extract -p /opt/car.lua /data/mapa.osm.pbf

echo "==> Preparando el calculo de rutas (osrm-partition y osrm-customize)"
docker run --rm -v "$VOLUMEN":/data "$IMAGEN" osrm-partition /data/mapa.osrm
docker run --rm -v "$VOLUMEN":/data "$IMAGEN" osrm-customize /data/mapa.osrm

# El mapa original ya no hace falta
docker run --rm -v "$VOLUMEN":/data alpine:3.20 rm -f /data/mapa.osm.pbf

echo
echo "Listo. Ahora en infra/demo/.env pon:  OSRM_URL=http://osrm:5000"
echo "y vuelve a correr ./desplegar.sh"

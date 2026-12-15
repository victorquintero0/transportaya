import { Inject, Injectable, Logger } from '@nestjs/common';
import { distanciaMetros, type Coordenada } from '@transportaya/dominio';
import { CONFIG, type Configuracion } from '../config.js';

/** Un recorrido por las calles entre dos puntos. */
export interface RutaCalculada {
  /** Metros por las calles, no en línea recta. */
  distanciaM: number;
  /** Segundos según el motor de rutas (sin tráfico). */
  duracionS: number;
  /** Puntos del recorrido, como [lat, lng], simplificados para dibujarlos en el mapa. */
  trazo: [number, number][];
}

const VIGENCIA_CACHE_MS = 10 * 60_000;
const MAX_CACHE = 500;
const MAX_PUNTOS_TRAZO = 150;
/** Cuántas fallas seguidas hacen falta para dejar de intentar un rato, y cuánto dura esa pausa. */
const FALLAS_PARA_PAUSAR = 3;
const PAUSA_MS = 30_000;
/** Si el motor "ajusta" el punto a una calle más lejos que esto, probablemente esté fuera de su mapa. */
const AJUSTE_MAXIMO_M = 300;

/**
 * Cliente del motor de rutas (OSRM). Da la distancia real por las calles para cotizar y el trazo para dibujarlo; sin él
 * (no configurado, caído o con respuestas absurdas) devuelve `null` y quien lo usa estima en línea recta como hasta
 * ahora. Nunca debe impedir que se cotice un viaje: tiene tiempo límite, memoria de lo ya calculado y se pausa solo
 * cuando falla varias veces seguidas.
 */
@Injectable()
export class MotorRutasService {
  private readonly log = new Logger('MotorRutas');
  private readonly cache = new Map<string, { ruta: RutaCalculada; hasta: number }>();
  private fallas = 0;
  private pausadoHasta = 0;

  constructor(@Inject(CONFIG) private readonly config: Configuracion) {}

  get configurado(): boolean {
    return !!this.config.OSRM_URL;
  }

  async ruta(origen: Coordenada, destino: Coordenada): Promise<RutaCalculada | null> {
    const base = this.config.OSRM_URL;
    if (!base) return null;
    const ahora = Date.now();
    if (ahora < this.pausadoHasta) return null;

    const clave = `${origen.lat.toFixed(5)},${origen.lng.toFixed(5)}|${destino.lat.toFixed(5)},${destino.lng.toFixed(5)}`;
    const guardada = this.cache.get(clave);
    if (guardada && guardada.hasta > ahora) return guardada.ruta;

    const url =
      `${base.replace(/\/+$/, '')}/route/v1/driving/` +
      `${origen.lng},${origen.lat};${destino.lng},${destino.lat}` +
      `?overview=simplified&geometries=geojson&alternatives=false&steps=false`;
    try {
      const respuesta = await fetch(url, {
        signal: AbortSignal.timeout(this.config.OSRM_TIMEOUT_MS),
      });
      if (!respuesta.ok) throw new Error(`HTTP ${respuesta.status}`);
      const ruta = this.interpretar(await respuesta.json(), origen, destino);
      this.fallas = 0;
      if (ruta) this.guardar(clave, ruta, ahora);
      return ruta;
    } catch (e) {
      this.fallas += 1;
      if (this.fallas >= FALLAS_PARA_PAUSAR) {
        this.pausadoHasta = Date.now() + PAUSA_MS;
        this.fallas = 0;
        this.log.warn(
          `El motor de rutas no responde (${String(e)}): se estima en línea recta por ${PAUSA_MS / 1000} s`,
        );
      }
      return null;
    }
  }

  /** Lee la respuesta de OSRM y descarta lo que no tiene sentido. */
  private interpretar(
    cuerpo: unknown,
    origen: Coordenada,
    destino: Coordenada,
  ): RutaCalculada | null {
    const c = cuerpo as {
      code?: string;
      routes?: { distance?: number; duration?: number; geometry?: { coordinates?: unknown } }[];
      waypoints?: { distance?: number }[];
    };
    const r = c.routes?.[0];
    if (c.code !== 'Ok' || !r) return null;
    const { distance, duration } = r;
    if (typeof distance !== 'number' || typeof duration !== 'number') return null;
    if (!Number.isFinite(distance) || !Number.isFinite(duration) || distance <= 0) return null;

    // Un recorrido por calles no puede ser más corto que la línea recta, ni exageradamente más largo.
    const recta = distanciaMetros(origen, destino);
    if (distance < recta * 0.9 || distance > Math.max(recta * 4, recta + 3000)) {
      this.log.warn(
        `Ruta descartada: ${Math.round(distance)} m por calles para ${Math.round(recta)} m en recta`,
      );
      return null;
    }
    // Si el punto quedó muy lejos de una calle, el motor no conoce esa zona.
    if ((c.waypoints ?? []).some((w) => (w.distance ?? 0) > AJUSTE_MAXIMO_M)) return null;

    const coords = Array.isArray(r.geometry?.coordinates)
      ? (r.geometry!.coordinates as unknown[])
      : [];
    const trazo = reducir(
      coords
        .filter((p): p is [number, number] => Array.isArray(p) && p.length >= 2)
        .map((p) => [Number(p[1]), Number(p[0])] as [number, number])
        .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng)),
    );
    return { distanciaM: Math.round(distance), duracionS: Math.round(duration), trazo };
  }

  private guardar(clave: string, ruta: RutaCalculada, ahora: number): void {
    if (this.cache.size >= MAX_CACHE) {
      const primera = this.cache.keys().next().value;
      if (primera !== undefined) this.cache.delete(primera);
    }
    this.cache.set(clave, { ruta, hasta: ahora + VIGENCIA_CACHE_MS });
  }
}

/** Deja como mucho `MAX_PUNTOS_TRAZO` puntos, repartidos parejo, conservando el primero y el último. */
function reducir(puntos: [number, number][]): [number, number][] {
  if (puntos.length <= MAX_PUNTOS_TRAZO) return puntos;
  const salida: [number, number][] = [];
  const paso = (puntos.length - 1) / (MAX_PUNTOS_TRAZO - 1);
  for (let i = 0; i < MAX_PUNTOS_TRAZO; i += 1) salida.push(puntos[Math.round(i * paso)]!);
  return salida;
}

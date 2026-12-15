/** Una lectura del GPS del teléfono. */
export interface Lectura {
  lat: number;
  lng: number;
  /** Radio de error que reporta el dispositivo, en metros. */
  precisionM: number | null;
  /** Instante de la lectura, en ms desde 1970. */
  t: number;
}

/** Con esta precisión ya no vale la pena esperar más lecturas. */
export const PRECISION_OBJETIVO_M = 25;
/** Hasta cuánto se espera una primera lectura (un GPS en frío puede tardar). */
export const ESPERA_MAXIMA_MS = 15_000;
/** Después de la primera lectura, cuánto se sigue escuchando para ver si mejora. */
export const REFINAR_MS = 6000;

/**
 * De varias lecturas, la más precisa. Una lectura sin precisión vale menos que cualquiera que la traiga, y a igual
 * precisión gana la más reciente. La primera lectura de un teléfono suele venir de WiFi o antenas, con error de cientos
 * de metros; las siguientes, ya con satélites, son mucho mejores.
 */
export function elegirMejorLectura(lecturas: readonly Lectura[]): Lectura | null {
  let mejor: Lectura | null = null;
  for (const l of lecturas) {
    if (!mejor) {
      mejor = l;
      continue;
    }
    const a = l.precisionM ?? Number.POSITIVE_INFINITY;
    const b = mejor.precisionM ?? Number.POSITIVE_INFINITY;
    if (a < b || (a === b && l.t > mejor.t)) mejor = l;
  }
  return mejor;
}

export type CalidadGps = 'buena' | 'regular' | 'baja' | 'desconocida';

/** Qué tan confiable es una ubicación para recoger a alguien. */
export function calidadDePrecision(precisionM: number | null | undefined): CalidadGps {
  if (precisionM === null || precisionM === undefined || !Number.isFinite(precisionM))
    return 'desconocida';
  if (precisionM <= 30) return 'buena';
  if (precisionM <= 100) return 'regular';
  return 'baja';
}

/** "±12 m", o "±1,2 km" cuando es muy grande. */
export function textoPrecision(precisionM: number): string {
  return precisionM >= 1000
    ? `±${(precisionM / 1000).toLocaleString('es-CO', { maximumFractionDigits: 1 })} km`
    : `±${Math.round(precisionM)} m`;
}

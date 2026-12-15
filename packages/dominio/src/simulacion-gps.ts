import { desplazar, type Coordenada } from './geo.js';
import type { PuntoGps } from './taximetro.js';

/**
 * Simulador de viajes con el ruido de un GPS de teléfono, para medir qué tan bien mide el taxímetro y comparar mejoras
 * con números en vez de a ojo. Solo se usa en pruebas. Es determinista: la misma semilla da el mismo viaje.
 *
 * El modelo es una aproximación de lo que se ve en la calle, no una medición: el error de posición de un GPS no es
 * independiente de una lectura a la siguiente (se arrastra varios segundos), a veces el teléfono avisa que está
 * impreciso y a veces no (rebotes entre edificios), y la velocidad que reporta el sistema (efecto Doppler) es mucho más
 * fina que la que sale de restar posiciones. Los parámetros de cada perfil se calibran con datos del piloto (D-24).
 */

export function aleatorio(semilla: number): () => number {
  let a = semilla >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

export interface PerfilRuido {
  /** Desviación del error de posición por eje, en metros. */
  sigmaM: number;
  /** Cuánto se arrastra el error de un segundo al siguiente (0 = independiente, cerca de 1 = casi igual). */
  rho: number;
  /** Episodios de rebote (edificios, túneles cortos) por hora de viaje: desplazan la posición decenas de metros. */
  rebotesPorHora: number;
  /** De los rebotes, qué parte el teléfono reporta como imprecisos (el resto parecen lecturas buenas). */
  rebotesAvisados: number;
  /** El teléfono reporta la velocidad del sistema (Doppler). */
  conVelocidad: boolean;
  /** Probabilidad de que falte una lectura. */
  perdida: number;
  /** El teléfono reporta la precisión. */
  conPrecision: boolean;
}

export const PERFILES: Record<string, PerfilRuido> = {
  cielo_abierto: {
    sigmaM: 3,
    rho: 0.9,
    rebotesPorHora: 0,
    rebotesAvisados: 1,
    conVelocidad: true,
    perdida: 0.01,
    conPrecision: true,
  },
  ciudad: {
    sigmaM: 6,
    rho: 0.9,
    rebotesPorHora: 6,
    rebotesAvisados: 0.6,
    conVelocidad: true,
    perdida: 0.02,
    conPrecision: true,
  },
  calles_estrechas: {
    sigmaM: 10,
    rho: 0.85,
    rebotesPorHora: 14,
    rebotesAvisados: 0.5,
    conVelocidad: true,
    perdida: 0.04,
    conPrecision: true,
  },
  sin_velocidad: {
    sigmaM: 6,
    rho: 0.9,
    rebotesPorHora: 6,
    rebotesAvisados: 0.6,
    conVelocidad: false,
    perdida: 0.02,
    conPrecision: true,
  },
  ruido_independiente: {
    sigmaM: 6,
    rho: 0,
    rebotesPorHora: 6,
    rebotesAvisados: 0.6,
    conVelocidad: true,
    perdida: 0.02,
    conPrecision: true,
  },
};

export interface ViajeSimulado {
  puntos: PuntoGps[];
  verdad: { distanciaM: number; tiempoDetenidoS: number; duracionS: number };
}

export interface OpcionesViaje {
  semilla: number;
  perfil: PerfilRuido;
  /** Largo aproximado del viaje, en metros. */
  largoM?: number;
  origen?: Coordenada;
  /** Instante de la primera lectura. */
  inicioMs?: number;
}

const UMBRAL_DETENIDO_MS = 3 / 3.6;
const SEGUNDOS_PARA_DETENIDO = 10;

/** Un viaje urbano: arranques, curvas, semáforos y trancones, con una lectura de GPS por segundo. */
export function simularViaje(o: OpcionesViaje): ViajeSimulado {
  const r = aleatorio(o.semilla);
  const origen = o.origen ?? { lat: 5.0689, lng: -75.5174 };
  const inicioMs = o.inicioMs ?? Date.UTC(2026, 9, 6, 15, 0, 0);
  const objetivoM = o.largoM ?? 6000;

  // ---- La verdad: posición y velocidad cada segundo
  let x = 0;
  let y = 0;
  let rumbo = r() * 2 * Math.PI;
  let v = 0;
  let distanciaM = 0;
  const verdad: { x: number; y: number; v: number }[] = [{ x, y, v }];
  let hastaCuadra = 0;
  let vMeta = 0;
  let pararAlFinal = false;
  let paradaS = 0;
  let girando = 0;
  let giroPorS = 0;
  while (distanciaM < objetivoM && verdad.length < 7200) {
    if (paradaS > 0) {
      paradaS -= 1;
      v = 0;
    } else {
      if (hastaCuadra <= 0) {
        // Nueva cuadra: 120–420 m, a 25–55 km/h; al final, casi la mitad de las veces hay semáforo o trancón.
        hastaCuadra = 120 + r() * 300;
        vMeta = (25 + r() * 30) / 3.6;
        pararAlFinal = r() < 0.55;
        if (r() < 0.45) {
          girando = 4 + Math.floor(r() * 4);
          giroPorS = ((r() < 0.5 ? -1 : 1) * (Math.PI / 2 + (r() - 0.5) * 0.6)) / girando;
        }
      }
      // Frena a tiempo para detenerse al final de la cuadra (desacelera 2 m/s²).
      const distanciaFrenado = (v * v) / 4 + 1;
      const objetivo = pararAlFinal && hastaCuadra < distanciaFrenado + v ? 0 : vMeta;
      v = objetivo > v ? Math.min(objetivo, v + 1.5) : Math.max(objetivo, v - 2);
      if (pararAlFinal && hastaCuadra < 3 && v < 1.5) {
        v = 0;
        paradaS = 10 + Math.floor(r() * 50);
        hastaCuadra = 0;
      }
    }
    if (girando > 0 && v > 0) {
      rumbo += giroPorS;
      girando -= 1;
    }
    x += Math.sin(rumbo) * v;
    y += Math.cos(rumbo) * v;
    distanciaM += v;
    hastaCuadra -= v;
    verdad.push({ x, y, v });
  }

  // El tiempo detenido verdadero: pausas de al menos 10 s a menos de 3 km/h (como lo cuenta el taxímetro).
  let tiempoDetenidoS = 0;
  let corrida = 0;
  for (const p of verdad) {
    if (p.v < UMBRAL_DETENIDO_MS) corrida += 1;
    else {
      if (corrida >= SEGUNDOS_PARA_DETENIDO) tiempoDetenidoS += corrida;
      corrida = 0;
    }
  }
  if (corrida >= SEGUNDOS_PARA_DETENIDO) tiempoDetenidoS += corrida;

  // ---- Lo que el teléfono reporta
  const { perfil } = o;
  let ex = 0;
  let ey = 0;
  let rebote: { restantes: number; dx: number; dy: number; avisado: boolean } | null = null;
  const puntos: PuntoGps[] = [];
  const k = Math.sqrt(1 - perfil.rho * perfil.rho);
  for (let t = 0; t < verdad.length; t += 1) {
    ex = perfil.rho * ex + k * perfil.sigmaM * normal(r);
    ey = perfil.rho * ey + k * perfil.sigmaM * normal(r);
    if (!rebote && r() < perfil.rebotesPorHora / 3600) {
      const m = 25 + r() * 45;
      const a = r() * 2 * Math.PI;
      rebote = {
        restantes: 3 + Math.floor(r() * 6),
        dx: Math.sin(a) * m,
        dy: Math.cos(a) * m,
        avisado: r() < perfil.rebotesAvisados,
      };
    }
    let dx = ex;
    let dy = ey;
    let precision = perfil.sigmaM * (1.4 + r() * 0.8);
    if (rebote) {
      dx += rebote.dx;
      dy += rebote.dy;
      if (rebote.avisado) precision = Math.hypot(rebote.dx, rebote.dy) * (0.9 + r() * 0.5);
      rebote.restantes -= 1;
      if (rebote.restantes <= 0) rebote = null;
    }
    if (r() < perfil.perdida) continue;
    const p = verdad[t]!;
    const px = p.x + dx;
    const py = p.y + dy;
    const pos = desplazar(origen, Math.hypot(px, py), (Math.atan2(px, py) * 180) / Math.PI);
    const punto: PuntoGps = { ...pos, instanteMs: inicioMs + t * 1000 };
    if (perfil.conPrecision) punto.precisionM = Math.round(precision * 10) / 10;
    if (perfil.conVelocidad) {
      const ruidoV = p.v < 0.3 ? Math.abs(normal(r)) * 0.15 : normal(r) * 0.25;
      punto.velocidadKmh = Math.max(0, (p.v + ruidoV) * 3.6);
    }
    puntos.push(punto);
  }

  return {
    puntos,
    verdad: {
      distanciaM: Math.round(distanciaM),
      tiempoDetenidoS,
      duracionS: verdad.length - 1,
    },
  };
}

import { describe, expect, it } from 'vitest';
import { PERFILES, aleatorio, simularViaje, type PerfilRuido } from './simulacion-gps.js';
import { Taximetro, resumirTrayectoria, type PuntoGps } from './taximetro.js';

/**
 * Qué tan bien mide el taxímetro con el ruido de un GPS de teléfono. Los viajes son simulados (ver simulacion-gps.ts):
 * sirven para comparar versiones del cálculo y evitar que empeore, no para afirmar cuánto se equivoca en la calle;
 * eso se calibra con los datos del piloto (D-24).
 */

const VIAJES = 30;

interface Errores {
  /** Error relativo de la distancia, en %. */
  distancia: number[];
  /** Error del tiempo detenido, en segundos. */
  detenido: number[];
}

function medir(
  perfil: PerfilRuido,
  transformar: (p: PuntoGps[], r: () => number) => PuntoGps[] = (p) => p,
): Errores {
  const e: Errores = { distancia: [], detenido: [] };
  for (let i = 1; i <= VIAJES; i += 1) {
    const v = simularViaje({ semilla: i * 7919, perfil });
    const r = resumirTrayectoria(transformar(v.puntos, aleatorio(i + 99)));
    e.distancia.push(((r.distanciaM - v.verdad.distanciaM) / v.verdad.distanciaM) * 100);
    e.detenido.push(r.tiempoDetenidoS - v.verdad.tiempoDetenidoS);
  }
  return e;
}

const media = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
const p95 = (a: number[]) =>
  [...a].map(Math.abs).sort((x, y) => x - y)[Math.floor(a.length * 0.95)]!;

describe('el simulador de viajes', () => {
  it('es determinista y se parece a un viaje de taxi', () => {
    const a = simularViaje({ semilla: 1, perfil: PERFILES.ciudad! });
    const b = simularViaje({ semilla: 1, perfil: PERFILES.ciudad! });
    expect(a).toEqual(b);
    expect(a.verdad.distanciaM).toBeGreaterThan(5900);
    expect(a.verdad.distanciaM).toBeLessThan(6200);
    // con semáforos y trancones: entre el 10 % y el 45 % del viaje detenido
    const fraccion = a.verdad.tiempoDetenidoS / a.verdad.duracionS;
    expect(fraccion).toBeGreaterThan(0.1);
    expect(fraccion).toBeLessThan(0.45);
  });
});

describe('precisión del taxímetro con GPS ruidoso (viajes simulados de unos 6 km)', () => {
  it.each(['cielo_abierto', 'ciudad', 'calles_estrechas', 'ruido_independiente'])(
    'con la velocidad del dispositivo (%s): la distancia y el tiempo detenido quedan muy cerca de la verdad',
    (nombre) => {
      const e = medir(PERFILES[nombre]!);
      expect(Math.abs(media(e.distancia))).toBeLessThan(0.5);
      expect(p95(e.distancia)).toBeLessThan(1.5);
      expect(Math.abs(media(e.detenido))).toBeLessThan(5);
      expect(p95(e.detenido)).toBeLessThan(15);
    },
  );

  it('sin la velocidad del dispositivo la medición es peor pero aceptable', () => {
    const e = medir(PERFILES.sin_velocidad!);
    expect(Math.abs(media(e.distancia))).toBeLessThan(3);
    expect(p95(e.distancia)).toBeLessThan(6);
    // el tiempo detenido no se pierde: sobre unos 250 s detenidos, se equivoca menos de 40 s en promedio
    expect(Math.abs(media(e.detenido))).toBeLessThan(40);
    expect(p95(e.detenido)).toBeLessThan(80);
  });

  it('lecturas cada 4 segundos en vez de cada segundo', () => {
    const e = medir(PERFILES.ciudad!, (p) => p.filter((_, i) => i % 4 === 0));
    expect(Math.abs(media(e.distancia))).toBeLessThan(1);
    expect(p95(e.distancia)).toBeLessThan(3);
    expect(p95(e.detenido)).toBeLessThan(25);
  });

  it('si el teléfono entrega la velocidad solo a ratos, no se pierde distancia', () => {
    const e = medir(PERFILES.ciudad!, (p, r) =>
      p.map((x) => (r() < 0.5 ? { ...x, velocidadKmh: null } : x)),
    );
    expect(Math.abs(media(e.distancia))).toBeLessThan(1);
    expect(p95(e.distancia)).toBeLessThan(3);
    expect(p95(e.detenido)).toBeLessThan(30);
  });

  it('si el teléfono reporta la velocidad pegada en cero mientras el vehículo avanza, igual se cobra el recorrido', () => {
    const e = medir(PERFILES.ciudad!, (p) => p.map((x) => ({ ...x, velocidadKmh: 0 })));
    // antes de este cuidado se cobraba casi nada: la velocidad decía "detenido" todo el viaje
    expect(Math.abs(media(e.distancia))).toBeLessThan(3);
    expect(p95(e.distancia)).toBeLessThan(8);
  });
});

describe('Taximetro: casos puntuales del GPS', () => {
  const origen = { lat: 5.0689, lng: -75.5174 };
  const T0 = Date.UTC(2026, 9, 6, 15, 0, 0);
  const punto = (s: number, m: number, extra: Partial<PuntoGps> = {}): PuntoGps => ({
    ...(m === 0 ? origen : { lat: origen.lat + m / 111_320, lng: origen.lng }),
    instanteMs: T0 + s * 1000,
    ...extra,
  });

  it('con la velocidad del dispositivo la distancia es la velocidad por el tiempo, no la suma de saltos de posición', () => {
    const t = new Taximetro();
    // 10 m/s (36 km/h) reales, pero la posición "tiembla" ±8 m de una lectura a la siguiente
    for (let s = 0; s <= 100; s += 1) {
      const temblor = s % 2 === 0 ? 8 : -8;
      t.agregar(punto(s, s * 10 + temblor, { precisionM: 10, velocidadKmh: 36 }));
    }
    const r = t.resumen();
    expect(r.distanciaM).toBeGreaterThan(995);
    expect(r.distanciaM).toBeLessThan(1005);
  });

  it('un rebote del GPS (salto de decenas de metros de ida y vuelta) no suma distancia', () => {
    const t = new Taximetro();
    for (let s = 0; s <= 30; s += 1) {
      const rebote = s >= 10 && s <= 14 ? 60 : 0;
      t.agregar(punto(s, s * 10 + rebote, { precisionM: 8, velocidadKmh: 36 }));
    }
    expect(t.resumen().distanciaM).toBeGreaterThan(295);
    expect(t.resumen().distanciaM).toBeLessThan(305);
  });

  it('un vehículo quieto con el GPS temblando no suma distancia ni se confunde con movimiento (sin velocidad)', () => {
    const t = new Taximetro();
    const r = aleatorio(5);
    for (let s = 0; s <= 120; s += 1) {
      t.agregar(punto(s, (r() - 0.5) * 16, { precisionM: 10 }));
    }
    const resumen = t.resumen();
    expect(resumen.distanciaM).toBeLessThan(30);
    expect(resumen.tiempoDetenidoS).toBeGreaterThan(100);
  });

  it('si la velocidad dice detenido pero el vehículo se aleja varios segundos, deja de creerle', () => {
    const t = new Taximetro();
    for (let s = 0; s <= 60; s += 1)
      t.agregar(punto(s, s * 10, { precisionM: 6, velocidadKmh: 0 })); // 10 m/s con velocidad en cero
    const r = t.resumen();
    expect(r.distanciaM).toBeGreaterThan(540);
    expect(r.distanciaM).toBeLessThan(640);
  });

  it('una lectura sin velocidad hereda la última si es reciente', () => {
    const t = new Taximetro();
    t.agregar(punto(0, 0, { precisionM: 5, velocidadKmh: 36 }));
    t.agregar(punto(1, 10, { precisionM: 5, velocidadKmh: 36 }));
    t.agregar(punto(2, 20, { precisionM: 5 })); // sin velocidad
    t.agregar(punto(3, 30, { precisionM: 5, velocidadKmh: 36 }));
    expect(t.resumen().distanciaM).toBe(30);
  });

  it('se descartan lecturas con precisión mayor a 50 m (antes, 100 m)', () => {
    const t = new Taximetro();
    t.agregar(punto(0, 0, { precisionM: 8 }));
    t.agregar(punto(1, 10, { precisionM: 80 }));
    t.agregar(punto(2, 20, { precisionM: 8 }));
    expect(t.resumen().puntosDescartados).toBe(1);
  });
});

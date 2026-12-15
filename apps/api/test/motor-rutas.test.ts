import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { desplazar } from '@transportaya/dominio';
import type { Configuracion } from '../src/config.js';
import { MotorRutasService } from '../src/rutas/motor-rutas.service.js';
import { baseDisponible, levantarApi, type Arnes } from './arnes.js';

/** Un OSRM de mentira: responde lo que cada prueba le indique y cuenta cuántas veces le preguntaron. */
let servidor: Server;
let url: string;
let peticiones = 0;
let respuesta: { estado: number; cuerpo: unknown; demoraMs?: number } = { estado: 200, cuerpo: {} };

beforeAll(async () => {
  servidor = createServer((req, res) => {
    peticiones += 1;
    setTimeout(() => {
      res.writeHead(respuesta.estado, { 'content-type': 'application/json' });
      res.end(JSON.stringify(respuesta.cuerpo));
    }, respuesta.demoraMs ?? 0);
    void req;
  });
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => servidor.close(() => r())));
beforeEach(() => {
  peticiones = 0;
});

const A = { lat: 5.0689, lng: -75.5174 };
const B = desplazar(A, 2000, 90); // 2 km en línea recta

/** Una respuesta de OSRM con un recorrido de `distancia` metros. */
function osrm(distancia: number, extra: Record<string, unknown> = {}, puntos = 4) {
  return {
    code: 'Ok',
    routes: [
      {
        distance: distancia,
        duration: distancia / 8,
        geometry: {
          coordinates: Array.from({ length: puntos }, (_, i) => [
            A.lng + (i * (B.lng - A.lng)) / (puntos - 1),
            A.lat + i * 0.0001,
          ]),
        },
      },
    ],
    waypoints: [{ distance: 12 }, { distance: 20 }],
    ...extra,
  };
}

function servicio(extra: Partial<Configuracion> = {}) {
  return new MotorRutasService({ OSRM_URL: url, OSRM_TIMEOUT_MS: 400, ...extra } as Configuracion);
}

describe('MotorRutasService', () => {
  it('sin OSRM_URL no hace nada', async () => {
    const s = servicio({ OSRM_URL: undefined });
    expect(s.configurado).toBe(false);
    expect(await s.ruta(A, B)).toBeNull();
    expect(peticiones).toBe(0);
  });

  it('devuelve la distancia por las calles y el trazo como [lat, lng]', async () => {
    respuesta = { estado: 200, cuerpo: osrm(2800) };
    const r = await servicio().ruta(A, B);
    expect(r).toMatchObject({ distanciaM: 2800, duracionS: 350 });
    expect(r!.trazo).toHaveLength(4);
    expect(r!.trazo[0]![0]).toBeCloseTo(A.lat, 4); // lat primero, aunque OSRM entrega [lng, lat]
    expect(r!.trazo[0]![1]).toBeCloseTo(A.lng, 4);
  });

  it('recuerda lo ya calculado: la misma ruta no se vuelve a pedir', async () => {
    respuesta = { estado: 200, cuerpo: osrm(2800) };
    const s = servicio();
    await s.ruta(A, B);
    await s.ruta(A, B);
    expect(peticiones).toBe(1);
  });

  it('descarta respuestas sin sentido: más corta que la línea recta o absurdamente larga', async () => {
    respuesta = { estado: 200, cuerpo: osrm(900) };
    expect(await servicio().ruta(A, B)).toBeNull();
    respuesta = { estado: 200, cuerpo: osrm(30_000) };
    expect(await servicio().ruta(A, B)).toBeNull();
  });

  it('descarta la ruta si el motor tuvo que mover el punto lejos (no conoce esa zona)', async () => {
    respuesta = {
      estado: 200,
      cuerpo: osrm(2800, { waypoints: [{ distance: 12 }, { distance: 4000 }] }),
    };
    expect(await servicio().ruta(A, B)).toBeNull();
  });

  it('descarta respuestas con error o mal formadas', async () => {
    respuesta = { estado: 200, cuerpo: { code: 'NoRoute' } };
    expect(await servicio().ruta(A, B)).toBeNull();
    respuesta = { estado: 200, cuerpo: { code: 'Ok', routes: [{ distance: 'x' }] } };
    expect(await servicio().ruta(A, B)).toBeNull();
    respuesta = { estado: 500, cuerpo: { code: 'Error' } };
    expect(await servicio().ruta(A, B)).toBeNull();
  });

  it('reduce el trazo a 150 puntos como máximo, conservando el primero y el último', async () => {
    respuesta = { estado: 200, cuerpo: osrm(2800, {}, 1000) };
    const r = await servicio().ruta(A, B);
    expect(r!.trazo).toHaveLength(150);
    expect(r!.trazo[0]![1]).toBeCloseTo(A.lng, 5);
    expect(r!.trazo[149]![1]).toBeCloseTo(B.lng, 5);
  });

  it('si tarda más que el tiempo límite devuelve null sin colgar la cotización', async () => {
    respuesta = { estado: 200, cuerpo: osrm(2800), demoraMs: 1500 };
    const inicio = Date.now();
    expect(await servicio().ruta(A, B)).toBeNull();
    expect(Date.now() - inicio).toBeLessThan(1200);
  });

  it('tras varias fallas seguidas deja de intentar un rato, y no cuesta tiempo en cada cotización', async () => {
    respuesta = { estado: 500, cuerpo: {} };
    const s = servicio();
    for (let i = 0; i < 3; i += 1) await s.ruta(desplazar(A, i * 500, 0), B);
    expect(peticiones).toBe(3);
    await s.ruta(desplazar(A, 9000, 0), B);
    expect(peticiones).toBe(3); // en pausa: no se le pregunta
  });
});

const hayBase = await baseDisponible();

describe.skipIf(!hayBase)('la cotización con y sin motor de rutas', () => {
  let conMotor: Arnes;
  let sinMotor: Arnes;
  beforeAll(async () => {
    sinMotor = await levantarApi();
    conMotor = await levantarApi({ OSRM_URL: url });
  }, 120_000);
  afterAll(async () => {
    await conMotor?.cerrar();
    await sinMotor?.cerrar();
  });

  async function cotizar(api: Arnes, telefono: string) {
    const sesion = await api.iniciarSesion(telefono, 'pasajero');
    const token = sesion.accessToken;
    expect(
      (await api.patch('/v1/pasajero/yo', { nombre: 'Valentina Ríos Mejía' }, token)).estado,
    ).toBe(200);
    expect((await api.post('/v1/pasajero/terminos', { version: '2026-10' }, token)).estado).toBe(
      200,
    );
    const origen = desplazar({ lat: 5.0689, lng: -75.5174 }, 22_000, 0);
    const destino = desplazar(origen, 2000, 90);
    respuesta = { estado: 200, cuerpo: osrm(2700) };
    const r = await api.post<any>('/v1/pasajero/cotizaciones', { origen, destino }, token);
    expect(r.estado).toBe(200);
    return r.cuerpo;
  }

  it('sin motor: la distancia es la recta con rodeo y se dice que es una estimación', async () => {
    const c = await cotizar(sinMotor, '3009100001');
    expect(c.ruta).toEqual({ fuente: 'estimada', trazo: [] });
    expect(c.distanciaM).toBeGreaterThan(2600); // 2.000 m × 1,35
    expect(c.distanciaM).toBeLessThan(2800);
  });

  it('con motor: la distancia es la de las calles, con el trazo, y el tiempo sigue el modelo de la ciudad', async () => {
    const c = await cotizar(conMotor, '3009100002');
    expect(c.ruta.fuente).toBe('calles');
    expect(c.ruta.trazo.length).toBeGreaterThan(1);
    expect(c.distanciaM).toBe(2700);
    // 22 km/h de velocidad media en la ciudad, no los ~29 km/h que daría el motor de rutas sin tráfico
    expect(c.duracionS).toBe(Math.round(2700 / (22 / 3.6)));
  });
});

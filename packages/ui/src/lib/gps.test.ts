import { describe, expect, it } from 'vitest';
import { calidadDePrecision, elegirMejorLectura, textoPrecision, type Lectura } from './gps.ts';

const l = (precisionM: number | null, t = 0): Lectura => ({ lat: 5, lng: -75, precisionM, t });

describe('elegirMejorLectura', () => {
  it('sin lecturas no hay ubicación', () => {
    expect(elegirMejorLectura([])).toBeNull();
  });
  it('se queda con la más precisa, no con la primera', () => {
    // la primera lectura de un teléfono suele ser de WiFi: ±900 m; luego llegan los satélites
    const mejor = elegirMejorLectura([l(900, 1), l(120, 2), l(18, 3), l(35, 4)]);
    expect(mejor?.precisionM).toBe(18);
  });
  it('una lectura sin precisión vale menos que cualquiera que la traiga', () => {
    expect(elegirMejorLectura([l(null, 1), l(400, 2)])?.precisionM).toBe(400);
  });
  it('a igual precisión gana la más reciente', () => {
    expect(elegirMejorLectura([l(20, 1), l(20, 9)])?.t).toBe(9);
  });
});

describe('calidadDePrecision', () => {
  it('clasifica por radio de error', () => {
    expect(calidadDePrecision(8)).toBe('buena');
    expect(calidadDePrecision(30)).toBe('buena');
    expect(calidadDePrecision(60)).toBe('regular');
    expect(calidadDePrecision(100)).toBe('regular');
    expect(calidadDePrecision(101)).toBe('baja');
    expect(calidadDePrecision(null)).toBe('desconocida');
  });
});

describe('textoPrecision', () => {
  it('en metros y, si es muy grande, en kilómetros', () => {
    expect(textoPrecision(12.4)).toBe('±12 m');
    expect(textoPrecision(1500)).toMatch(/^±1,5 km$/);
  });
});

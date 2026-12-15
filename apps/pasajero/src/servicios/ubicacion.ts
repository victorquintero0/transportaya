import { create } from 'zustand';
import {
  ESPERA_MAXIMA_MS,
  PRECISION_OBJETIVO_M,
  REFINAR_MS,
  elegirMejorLectura,
  type Lectura,
} from '@transportaya/ui';

/** Plaza de Bolívar de Manizales: punto de partida cuando no tenemos la ubicación del pasajero. */
export const CENTRO_MANIZALES = { lat: 5.0689, lng: -75.5174 };

export type EstadoUbicacion = 'sin_pedir' | 'buscando' | 'ok' | 'sin_permiso' | 'no_disponible';

interface Ubicacion {
  posicion: { lat: number; lng: number; precisionM: number | null } | null;
  estado: EstadoUbicacion;
  /** Pide la ubicación una vez (PAS-20). Solo se llama cuando el pasajero va a fijar su origen, no al abrir la app. */
  pedir: () => Promise<void>;
}

export const useUbicacion = create<Ubicacion>((set, get) => ({
  posicion: null,
  estado: 'sin_pedir',
  pedir: async () => {
    if (get().estado === 'buscando') return;
    if (!('geolocation' in navigator)) {
      set({ estado: 'no_disponible' });
      return;
    }
    set({ estado: 'buscando' });
    await new Promise<void>((resolver) => {
      const lecturas: Lectura[] = [];
      let vigilancia: number | null = null;
      let refinar: ReturnType<typeof setTimeout> | null = null;
      let terminado = false;

      // Se queda con la lectura más precisa: la primera de un teléfono suele ser de WiFi o antenas, con error de
      // cientos de metros, y las siguientes (ya con satélites) son mucho mejores.
      const terminar = (error?: GeolocationPositionError) => {
        if (terminado) return;
        terminado = true;
        clearTimeout(limite);
        if (refinar) clearTimeout(refinar);
        if (vigilancia !== null) navigator.geolocation.clearWatch(vigilancia);
        const mejor = elegirMejorLectura(lecturas);
        if (mejor) {
          set({
            posicion: { lat: mejor.lat, lng: mejor.lng, precisionM: mejor.precisionM },
            estado: 'ok',
          });
        } else {
          set({
            estado: error?.code === error?.PERMISSION_DENIED ? 'sin_permiso' : 'no_disponible',
          });
        }
        resolver();
      };

      const limite = setTimeout(() => terminar(), ESPERA_MAXIMA_MS);
      vigilancia = navigator.geolocation.watchPosition(
        (g) => {
          lecturas.push({
            lat: g.coords.latitude,
            lng: g.coords.longitude,
            precisionM: g.coords.accuracy,
            t: g.timestamp,
          });
          const mejor = elegirMejorLectura(lecturas);
          if ((mejor?.precisionM ?? Number.POSITIVE_INFINITY) <= PRECISION_OBJETIVO_M) terminar();
          else refinar ??= setTimeout(() => terminar(), REFINAR_MS);
        },
        (e) => {
          // Sin permiso no hay nada que esperar; cualquier otro error puede pasar mientras el GPS arranca.
          if (e.code === e.PERMISSION_DENIED) terminar(e);
        },
        // maximumAge 0: nada de ubicaciones guardadas de hace rato
        { enableHighAccuracy: true, maximumAge: 0, timeout: ESPERA_MAXIMA_MS },
      );
    });
  },
}));

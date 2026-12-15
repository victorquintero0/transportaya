import { distanciaMetros, type Coordenada } from './geo.js';

/** Un punto del GPS del conductor. */
export interface PuntoGps extends Coordenada {
  /** Instante de la lectura, en milisegundos desde 1970. */
  instanteMs: number;
  /** Precisión horizontal reportada por el dispositivo, en metros. */
  precisionM?: number | null;
  /** Velocidad que reporta el dispositivo (efecto Doppler: más fiable que la calculada). */
  velocidadKmh?: number | null;
}

/**
 * Umbrales del taxímetro (RN-015, D-24). Los valores por defecto son propuestas de ingeniería que se calibran
 * con los datos del piloto.
 */
export interface ParametrosTaximetro {
  /** Se descartan lecturas menos precisas que esto. */
  precisionMaximaM: number;
  /** Un salto más rápido que esto entre dos lecturas es un error del GPS y se descarta. */
  velocidadMaximaKmh: number;
  /** Por debajo de esta velocidad el vehículo se considera detenido. */
  umbralDetenidoKmh: number;
  /** El vehículo debe estar detenido al menos este tiempo para que cuente como tiempo detenido. */
  segundosParaDetenido: number;
  /** Una pausa sin lecturas mayor a esto es un tramo sin señal. */
  huecoMaximoS: number;
  /** Menor movimiento que esto es ruido del GPS, no desplazamiento. */
  movimientoMinimoM: number;
  /** Factor con que se corrige la distancia en línea recta de un tramo sin señal (1 = sin corrección). */
  factorHuecos: number;
  /**
   * Sin velocidad del dispositivo, un desplazamiento solo cuenta cuando supera este múltiplo de la precisión que
   * reporta el GPS: dentro de ese radio no se sabe si el vehículo se movió o es ruido.
   */
  factorRuido: number;
  /** Aceleración que un vehículo puede tener: un salto que la exige es un error del GPS, no un movimiento. */
  aceleracionMaximaMs2: number;
  /** Lecturas seguidas que se descartan como saltos antes de aceptar que el vehículo sí se movió allá. */
  descartesSeguidosMaximos: number;
  /** Con velocidad del dispositivo: diferencia mínima entre posición y velocidad para dudar de la posición. */
  toleranciaCoherenciaM: number;
}

export const TAXIMETRO_POR_DEFECTO: ParametrosTaximetro = {
  precisionMaximaM: 50,
  velocidadMaximaKmh: 200,
  umbralDetenidoKmh: 3,
  segundosParaDetenido: 10,
  huecoMaximoS: 60,
  movimientoMinimoM: 3,
  factorHuecos: 1,
  factorRuido: 2,
  aceleracionMaximaMs2: 6,
  descartesSeguidosMaximos: 6,
  toleranciaCoherenciaM: 10,
};

export interface ResumenTaximetro {
  /** Metros recorridos, incluidos los tramos sin señal estimados en línea recta. */
  distanciaM: number;
  /** Segundos entre la primera y la última lectura aceptada. */
  duracionS: number;
  /** Segundos detenido, ya sea en semáforos, trancones o esperando. Es lo que se cobra por minuto. */
  tiempoDetenidoS: number;
  /** Parte de `distanciaM` que se estimó en tramos sin señal. */
  distanciaEnHuecosM: number;
  /** Segundos sin lecturas del GPS. */
  segundosSinSenal: number;
  puntosUsados: number;
  puntosDescartados: number;
}

/** Dentro de esta fracción del radio de ruido, el vehículo se considera todavía en reposo respecto al ancla. */
const FRACCION_REPOSO = 0.75;
/** Si la velocidad dice "detenido" pero la posición se alejó más que esto (varias veces el ruido), una de las dos miente. */
const ALEJAMIENTO_QUE_CONTRADICE_M = 40;
/** Cuánto tiene que durar esa contradicción: un rebote del GPS dura unos segundos, un vehículo en marcha no regresa. */
const CONTRADICCION_MINIMA_S = 10;
/**
 * Cuánto se deja de creer en la velocidad del dispositivo después de una contradicción: un minuto la primera vez y el
 * doble cada vez que se repite (un teléfono que reporta mal la velocidad lo seguirá haciendo).
 */
const DESCONFIANZA_MS = 60_000;
const DESCONFIANZA_MAXIMA_MS = 3_600_000;
/** Una lectura sin velocidad hereda la última que se conoció si es de hace menos que esto. */
const VELOCIDAD_VIGENTE_MS = 5000;

/** La velocidad que reporta el dispositivo, en m/s, o `null` si no la trae. */
function velocidadMs(p: PuntoGps): number | null {
  const v = p.velocidadKmh;
  return v === null || v === undefined || !Number.isFinite(v) ? null : Math.max(0, v) / 3.6;
}

/**
 * Taxímetro por GPS. Va recibiendo lecturas en orden y puede consultarse en cualquier momento,
 * así la app muestra el valor en vivo y el servidor repite el cálculo con la trayectoria guardada.
 *
 * Cómo mide, pensado para que el ruido normal del GPS no cambie el cobro:
 * - **Con la velocidad del dispositivo** (la que entrega el sistema por efecto Doppler, mucho más fina que restar
 *   posiciones) la distancia es la velocidad por el tiempo. La posición solo sirve para dudar: si dice que el vehículo
 *   se movió menos de lo que dice la velocidad, se cobra lo menor; un salto de posición no suma. Si solo una de las dos
 *   lecturas de un tramo trae velocidad, se usa esa. Si la velocidad dice "detenido" pero el vehículo se alejó de verdad,
 *   se deja de creer en ella un minuto y se mide por posición.
 * - **Sin velocidad** se mide entre puntos "ancla": una lectura solo mueve el ancla cuando se alejó más que el ruido
 *   del GPS (según la precisión que reporta), así el temblor de un vehículo quieto no suma metros ni se confunde con
 *   movimiento; y se descartan los saltos que ningún vehículo podría hacer.
 * - Detenido es menos de 3 km/h durante al menos 10 s (RN-015.5).
 */
export class Taximetro {
  private readonly p: ParametrosTaximetro;
  private ultimo: PuntoGps | null = null;
  private primero: PuntoGps | null = null;
  /** Referencia de la medición por posición: último punto desde el que se midió. */
  private ancla: PuntoGps | null = null;
  /** Último instante en que el vehículo seguía prácticamente en el ancla (para separar la quietud del arranque). */
  private instanteEnReposoMs = 0;
  /** Dónde empezó la parada que dice la velocidad del dispositivo, para comprobar que de verdad no se movió. */
  private anclaParada: PuntoGps | null = null;
  /** Segundos seguidos en que la posición se alejó de donde la velocidad dice que está parado. */
  private contradiccionS = 0;
  private contradicciones = 0;
  /** Última velocidad que trajo el dispositivo, para las lecturas que llegan sin ella. */
  private ultimaVelocidad: { ms: number; instanteMs: number } | null = null;
  private desconfiarHastaMs = 0;
  /** Velocidad reciente (m/s), para juzgar si un salto de posición es posible. */
  private velocidadReferencia = 0;
  private descartesSeguidos = 0;
  private distanciaM = 0;
  private distanciaEnHuecosM = 0;
  private segundosSinSenal = 0;
  private tiempoDetenidoS = 0;
  /** Segundos seguidos a baja velocidad: solo cuentan si llegan a `segundosParaDetenido`. */
  private corridaDetenidoS = 0;
  private usados = 0;
  private descartados = 0;

  constructor(parametros: Partial<ParametrosTaximetro> = {}) {
    this.p = { ...TAXIMETRO_POR_DEFECTO, ...parametros };
  }

  agregar(punto: PuntoGps): void {
    const { p } = this;
    if ((punto.precisionM ?? 0) > p.precisionMaximaM) {
      this.descartados += 1;
      return;
    }
    const previo = this.ultimo;
    if (!previo) {
      this.primero = punto;
      this.velocidadReferencia = velocidadMs(punto) ?? 0;
      this.aceptar(punto, true);
      return;
    }

    const dt = (punto.instanteMs - previo.instanteMs) / 1000;
    if (dt <= 0) {
      this.descartados += 1; // repetida o fuera de orden
      return;
    }
    const d = distanciaMetros(previo, punto);
    if ((d / dt) * 3.6 > p.velocidadMaximaKmh) {
      this.descartados += 1; // salto imposible: error del GPS
      return;
    }

    if (dt > p.huecoMaximoS) {
      this.cerrarCorrida();
      const estimada = d * p.factorHuecos;
      this.segundosSinSenal += dt;
      this.distanciaM += estimada;
      this.distanciaEnHuecosM += estimada;
      this.anclaParada = null;
      this.contradiccionS = 0;
      this.aceptar(punto, true);
      return;
    }

    const vPrevia = this.velocidadDe(previo);
    const vActual = this.velocidadDe(punto);
    const propia = velocidadMs(punto);
    if (propia !== null) this.ultimaVelocidad = { ms: propia, instanteMs: punto.instanteMs };
    if (
      (vActual !== null || vPrevia !== null) &&
      punto.instanteMs >= this.desconfiarHastaMs &&
      this.conVelocidad(punto, previo, vPrevia, vActual, d, dt)
    ) {
      this.aceptar(punto, true);
      return;
    }
    // Sin velocidad que valga, la parada que se vigilaba por velocidad deja de tener sentido.
    this.anclaParada = null;
    this.contradiccionS = 0;
    if (this.porPosicion(punto)) this.aceptar(punto, false);
  }

  /** La velocidad de una lectura: la suya, o la última conocida si es reciente (un teléfono la entrega a ratos). */
  private velocidadDe(punto: PuntoGps): number | null {
    const propia = velocidadMs(punto);
    if (propia !== null) return propia;
    const u = this.ultimaVelocidad;
    return u && punto.instanteMs - u.instanteMs <= VELOCIDAD_VIGENTE_MS ? u.ms : null;
  }

  /** Registra la lectura como válida; si se midió por velocidad, la posición también es la nueva referencia. */
  private aceptar(punto: PuntoGps, reiniciarAncla: boolean): void {
    if (reiniciarAncla) {
      this.ancla = punto;
      this.instanteEnReposoMs = punto.instanteMs;
    }
    this.ultimo = punto;
    this.descartesSeguidos = 0;
    this.usados += 1;
  }

  /** Radio dentro del cual un desplazamiento puede ser solo ruido del GPS. */
  private ruido(...lecturas: (PuntoGps | null)[]): number {
    const { p } = this;
    const precision = Math.max(0, ...lecturas.map((l) => l?.precisionM ?? 0));
    return Math.max(p.movimientoMinimoM, p.factorRuido * precision);
  }

  /** Mide un tramo con la velocidad del dispositivo. Devuelve `false` si la velocidad contradice la posición. */
  private conVelocidad(
    punto: PuntoGps,
    previo: PuntoGps,
    vPrevia: number | null,
    vActual: number | null,
    d: number,
    dt: number,
  ): boolean {
    const { p } = this;
    const umbral = p.umbralDetenidoKmh / 3.6;
    const v = vActual ?? vPrevia ?? 0;
    const anterior = vPrevia ?? v;
    const parado = v < umbral;

    if (parado) {
      this.anclaParada ??= previo;
      const lejos = Math.max(ALEJAMIENTO_QUE_CONTRADICE_M, 3 * this.ruido(punto, this.anclaParada));
      if (distanciaMetros(this.anclaParada, punto) > lejos) this.contradiccionS += dt;
      else this.contradiccionS = 0;
      if (this.contradiccionS >= CONTRADICCION_MINIMA_S) {
        // La velocidad dice "detenido" y el vehículo se alejó de verdad: no se puede creer en la velocidad. Se vuelve a
        // medir por posición desde donde empezó la supuesta parada.
        this.contradiccionS = 0;
        this.corridaDetenidoS = 0;
        this.ancla = this.anclaParada;
        this.instanteEnReposoMs = this.anclaParada.instanteMs;
        this.anclaParada = null;
        this.contradicciones += 1;
        this.desconfiarHastaMs =
          punto.instanteMs +
          Math.min(DESCONFIANZA_MS * 2 ** (this.contradicciones - 1), DESCONFIANZA_MAXIMA_MS);
        return false;
      }
    } else {
      this.anclaParada = null;
      this.contradiccionS = 0;
    }

    // Por debajo del umbral la velocidad es ruido del receptor: vale cero.
    const efectiva = (x: number) => (x < umbral ? 0 : x);
    const porVelocidad = ((efectiva(anterior) + efectiva(v)) / 2) * dt;
    const tolerancia = Math.max(
      p.toleranciaCoherenciaM,
      (previo.precisionM ?? 0) + (punto.precisionM ?? 0),
    );
    // Posición y velocidad coinciden: se confía en la velocidad. Si no, se cobra lo menor de las dos.
    const coherente = Math.abs(d - porVelocidad) <= tolerancia;
    this.distanciaM += coherente ? porVelocidad : Math.min(d, porVelocidad);

    if (parado) this.corridaDetenidoS += dt;
    else this.cerrarCorrida();
    this.velocidadReferencia = v;
    return true;
  }

  /** Sin velocidad del dispositivo. Devuelve `true` si la lectura movió el ancla (se midió un tramo). */
  private porPosicion(punto: PuntoGps): boolean {
    const { p } = this;
    const ancla = this.ancla!;
    const tau = (punto.instanteMs - ancla.instanteMs) / 1000;
    const dA = distanciaMetros(ancla, punto);
    const ruido = this.ruido(punto, ancla);

    // Un salto que ningún vehículo podría hacer desde donde iba: error del GPS (rebote entre edificios).
    const posible =
      this.velocidadReferencia * tau + 0.5 * p.aceleracionMaximaMs2 * tau * tau + ruido;
    if (dA > posible && this.descartesSeguidos < p.descartesSeguidosMaximos) {
      this.descartados += 1;
      this.descartesSeguidos += 1;
      return false;
    }

    // Dentro del radio de ruido no se sabe si se movió: se espera a ver si se aleja.
    if (dA < ruido) {
      if (dA < FRACCION_REPOSO * ruido) this.instanteEnReposoMs = punto.instanteMs;
      this.ultimo = punto;
      this.usados += 1;
      this.descartesSeguidos = 0;
      return false;
    }

    // Se alejó del ancla. Lo que pasó antes de que arrancara fue quietud; solo el resto es movimiento.
    const quietoS = Math.max(0, (this.instanteEnReposoMs - ancla.instanteMs) / 1000);
    const movimientoS = Math.max(tau - quietoS, 1);
    this.corridaDetenidoS += quietoS;
    const promedio = dA / movimientoS;
    if (promedio * 3.6 < p.umbralDetenidoKmh) {
      this.corridaDetenidoS += movimientoS;
    } else {
      this.cerrarCorrida();
      this.distanciaM += dA;
    }
    this.velocidadReferencia = dA / tau;
    this.ancla = punto;
    this.instanteEnReposoMs = punto.instanteMs;
    return true;
  }

  private cerrarCorrida(): void {
    if (this.corridaDetenidoS >= this.p.segundosParaDetenido) {
      this.tiempoDetenidoS += this.corridaDetenidoS;
    }
    this.corridaDetenidoS = 0;
  }

  resumen(): ResumenTaximetro {
    // Lo que lleva quieto sin que el ancla se haya movido también cuenta como parte de la detención en curso.
    const pendiente = this.ancla
      ? Math.max(0, (this.instanteEnReposoMs - this.ancla.instanteMs) / 1000)
      : 0;
    const total = this.corridaDetenidoS + pendiente;
    const corrida = total >= this.p.segundosParaDetenido ? total : 0;
    const duracion =
      this.primero && this.ultimo ? (this.ultimo.instanteMs - this.primero.instanteMs) / 1000 : 0;
    return {
      distanciaM: Math.round(this.distanciaM),
      duracionS: Math.round(duracion),
      tiempoDetenidoS: Math.round(this.tiempoDetenidoS + corrida),
      distanciaEnHuecosM: Math.round(this.distanciaEnHuecosM),
      segundosSinSenal: Math.round(this.segundosSinSenal),
      puntosUsados: this.usados,
      puntosDescartados: this.descartados,
    };
  }
}

/** Calcula el resumen de una trayectoria completa, por ejemplo la guardada en el servidor. */
export function resumirTrayectoria(
  puntos: readonly PuntoGps[],
  parametros: Partial<ParametrosTaximetro> = {},
): ResumenTaximetro {
  const t = new Taximetro(parametros);
  for (const punto of [...puntos].sort((a, b) => a.instanteMs - b.instanteMs)) t.agregar(punto);
  return t.resumen();
}

export interface Medicion {
  distanciaM: number;
  tiempoDetenidoS: number;
}

export interface ToleranciaTaximetro {
  /** Diferencia relativa que se acepta (RN-015: 10 %). */
  relativa: number;
  /** Diferencia absoluta mínima que siempre se acepta, para que un viaje corto no dispare alertas. */
  distanciaM: number;
  tiempoS: number;
}

export const TOLERANCIA_POR_DEFECTO: ToleranciaTaximetro = {
  relativa: 0.1,
  distanciaM: 200,
  tiempoS: 30,
};

export interface ComparacionMediciones {
  excede: boolean;
  diferenciaDistanciaM: number;
  diferenciaTiempoS: number;
}

/** Compara lo que midió el taxímetro de la app con lo que calcula el servidor (RN-015.3). */
export function compararMediciones(
  taximetro: Medicion,
  servidor: Medicion,
  tolerancia: ToleranciaTaximetro = TOLERANCIA_POR_DEFECTO,
): ComparacionMediciones {
  const dd = Math.abs(taximetro.distanciaM - servidor.distanciaM);
  const dt = Math.abs(taximetro.tiempoDetenidoS - servidor.tiempoDetenidoS);
  const excedeDistancia =
    dd > tolerancia.distanciaM &&
    dd > tolerancia.relativa * Math.max(taximetro.distanciaM, servidor.distanciaM);
  const excedeTiempo =
    dt > tolerancia.tiempoS &&
    dt > tolerancia.relativa * Math.max(taximetro.tiempoDetenidoS, servidor.tiempoDetenidoS);
  return {
    excede: excedeDistancia || excedeTiempo,
    diferenciaDistanciaM: dd,
    diferenciaTiempoS: dt,
  };
}

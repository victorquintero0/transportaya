import { Icono, calidadDePrecision, textoPrecision, useAhora } from '@transportaya/ui';
import { useUbicacion } from '../servicios/gps.ts';

/** Si no llegan lecturas del GPS desde hace más de esto, algo anda mal. */
const SIN_LECTURAS_MS = 10_000;

/**
 * Avisa cuando el GPS no está bien: sin lecturas o con la señal débil. Con el taxímetro andando importa, porque el
 * cobro depende de lo que mida el GPS (RN-015): conviene que el conductor lo sepa y pueda hacer algo.
 */
export function AvisoGps() {
  const posicion = useUbicacion((s) => s.posicion);
  const simulado = useUbicacion((s) => s.simulado);
  const ahora = useAhora(2000);
  if (simulado) return null;

  let texto: string | null = null;
  if (!posicion || ahora - posicion.t > SIN_LECTURAS_MS) {
    texto = 'No estamos recibiendo tu GPS. Revisa que la ubicación esté activa y cielo despejado.';
  } else if (
    calidadDePrecision(posicion.precisionM) === 'baja' ||
    (posicion.precisionM ?? 0) > 50
  ) {
    texto = `Señal GPS débil (${textoPrecision(posicion.precisionM ?? 0)}): el taxímetro puede ser menos exacto.`;
  }
  if (!texto) return null;
  return (
    <p
      id="aviso-gps"
      role="status"
      className="mx-5 flex items-start gap-2 rounded-xl bg-sol/10 px-4 py-3 text-sm font-bold text-sol"
    >
      <Icono nombre="alerta" tamano={18} className="mt-0.5 shrink-0" /> {texto}
    </p>
  );
}

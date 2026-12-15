import type { NombreIcono } from '@transportaya/ui';
import type { MetodoPago, Viaje } from './tipos.ts';

/** Cómo se llama y cómo se dibuja cada forma de pago del viaje (RN-050). */
export const NOMBRE_PAGO: Record<Viaje['metodoPago'], string> = {
  efectivo: 'Efectivo',
  transferencia: 'Transferencia',
  tarjeta: 'Tarjeta',
  local: 'Pago local',
  corporativo: 'Empresa',
};

export function iconoPago(metodo: Viaje['metodoPago'] | MetodoPago): NombreIcono {
  switch (metodo) {
    case 'corporativo':
      return 'maletin';
    case 'tarjeta':
      return 'tarjeta';
    case 'transferencia':
      return 'billetera';
    default:
      return 'efectivo';
  }
}

/** Frase para «cómo pagas» en el seguimiento del viaje. */
export function fraseDePago(viaje: Pick<Viaje, 'metodoPago' | 'corporativo'>): string {
  switch (viaje.metodoPago) {
    case 'corporativo':
      return `Lo paga ${viaje.corporativo?.empresa ?? 'tu empresa'}`;
    case 'tarjeta':
      return 'Pagas con tarjeta';
    case 'transferencia':
      return 'Pagas por transferencia al conductor';
    default:
      return 'Pagas en efectivo';
  }
}

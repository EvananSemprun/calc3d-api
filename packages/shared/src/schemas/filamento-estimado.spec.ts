import { SettingsUpdateSchema } from './api';

/**
 * Fase 2 del conteo rápido: las fracciones con que se estima un rollo abierto sin
 * pesar. Son FRACCIONES del rollo (0.5 = medio), así que solo valen de 0 a 1: un
 * 50 tipeado como porcentaje valuaría cada rollo abierto como 50 rollos.
 */
describe('SettingsUpdateSchema — fracciones del rollo estimado', () => {
  it('acepta fracciones entre 0 y 1, bordes incluidos', () => {
    for (const v of [0, 0.15, 0.5, 1]) {
      expect(SettingsUpdateSchema.safeParse({ filamentoEstimadoEnUso: v }).success).toBe(true);
      expect(SettingsUpdateSchema.safeParse({ filamentoEstimadoPorAcabarse: v }).success).toBe(true);
    }
  });

  it('rechaza un porcentaje tipeado como entero y un negativo', () => {
    expect(SettingsUpdateSchema.safeParse({ filamentoEstimadoEnUso: 50 }).success).toBe(false);
    expect(SettingsUpdateSchema.safeParse({ filamentoEstimadoPorAcabarse: -0.1 }).success).toBe(false);
  });
});

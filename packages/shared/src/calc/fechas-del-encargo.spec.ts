import { fechasDelEncargo } from './fechas-del-encargo';

const AHORA = new Date('2026-11-30T15:00:00Z');
const ANTES = new Date('2026-11-20T10:00:00Z');
const VACIAS = { readyAt: null, deliveredAt: null };

describe('fechasDelEncargo', () => {
  it.each(['QUOTED', 'CONFIRMED', 'IN_PRODUCTION'] as const)('%s deja las dos fechas en null', (estado) => {
    expect(fechasDelEncargo(estado, { readyAt: ANTES, deliveredAt: ANTES }, AHORA)).toEqual(VACIAS);
  });

  it('READY fija readyAt y deja deliveredAt en null', () => {
    expect(fechasDelEncargo('READY', VACIAS, AHORA)).toEqual({ readyAt: AHORA, deliveredAt: null });
  });

  it('DELIVERED directo fija las dos', () => {
    expect(fechasDelEncargo('DELIVERED', VACIAS, AHORA)).toEqual({ readyAt: AHORA, deliveredAt: AHORA });
  });

  it('DELIVERED conserva el readyAt que ya tenía', () => {
    expect(fechasDelEncargo('DELIVERED', { readyAt: ANTES, deliveredAt: null }, AHORA)).toEqual({
      readyAt: ANTES,
      deliveredAt: AHORA,
    });
  });

  it('pasar a DELIVERED de nuevo no mueve la fecha ya guardada', () => {
    expect(fechasDelEncargo('DELIVERED', { readyAt: ANTES, deliveredAt: ANTES }, AHORA)).toEqual({
      readyAt: ANTES,
      deliveredAt: ANTES,
    });
  });

  it('DELIVERED → READY borra deliveredAt y conserva readyAt', () => {
    expect(fechasDelEncargo('READY', { readyAt: ANTES, deliveredAt: ANTES }, AHORA)).toEqual({
      readyAt: ANTES,
      deliveredAt: null,
    });
  });

  it('DELIVERED → IN_PRODUCTION borra las dos', () => {
    expect(fechasDelEncargo('IN_PRODUCTION', { readyAt: ANTES, deliveredAt: ANTES }, AHORA)).toEqual(VACIAS);
  });

  it('CANCELLED desde DELIVERED conserva readyAt (el filamento se gastó) y borra deliveredAt', () => {
    expect(fechasDelEncargo('CANCELLED', { readyAt: ANTES, deliveredAt: ANTES }, AHORA)).toEqual({
      readyAt: ANTES,
      deliveredAt: null,
    });
  });

  it('CANCELLED sin haberse producido queda sin fechas', () => {
    expect(fechasDelEncargo('CANCELLED', VACIAS, AHORA)).toEqual(VACIAS);
  });
});

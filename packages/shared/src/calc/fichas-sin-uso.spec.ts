import { fichasSinUso, type FichaParaSinUso } from './fichas-sin-uso';

// Cerrando noviembre: la ventana de «3 meses» es septiembre, octubre y noviembre,
// o sea desde el 2026-09-01 inclusive.
const MES = '2026-11';
const vieja = (id: string, extra: Partial<FichaParaSinUso> = {}): FichaParaSinUso => ({
  id,
  status: 'ACTIVE',
  creadaEl: '2026-03-01',
  ...extra,
});

describe('fichasSinUso', () => {
  it('sugiere una ACTIVE con 0 rollos y la última compra el 2026-08-31', () => {
    expect(fichasSinUso(MES, [vieja('a')], { a: 0 }, [{ materialId: 'a', date: '2026-08-31' }])).toEqual(['a']);
  });

  it('no sugiere si compró el 2026-09-01 (borde inclusivo)', () => {
    expect(fichasSinUso(MES, [vieja('a')], { a: 0 }, [{ materialId: 'a', date: '2026-09-01' }])).toEqual([]);
  });

  it('no sugiere si tiene rollos', () => {
    expect(fichasSinUso(MES, [vieja('a')], { a: 1 }, [])).toEqual([]);
  });

  it('una ficha ausente de rollosPorFicha cuenta como 0', () => {
    expect(fichasSinUso(MES, [vieja('a')], {}, [])).toEqual(['a']);
  });

  it('no sugiere DISCONTINUED ni SOLO_PEDIDO_ESPECIAL', () => {
    const fichas = [vieja('d', { status: 'DISCONTINUED' }), vieja('s', { status: 'SOLO_PEDIDO_ESPECIAL' })];
    expect(fichasSinUso(MES, fichas, {}, [])).toEqual([]);
  });

  it('no sugiere una ficha creada el 2026-09-15 aunque nunca se compró', () => {
    expect(fichasSinUso(MES, [vieja('a', { creadaEl: '2026-09-15' })], {}, [])).toEqual([]);
  });

  it('sugiere una ficha creada el 2026-08-31 que nunca se compró', () => {
    expect(fichasSinUso(MES, [vieja('a', { creadaEl: '2026-08-31' })], {}, [])).toEqual(['a']);
  });

  it('la compra de OTRA ficha no la salva', () => {
    expect(fichasSinUso(MES, [vieja('a')], {}, [{ materialId: 'b', date: '2026-11-10' }])).toEqual(['a']);
  });

  it('cruza el año: cerrando enero la ventana arranca el 1 de noviembre', () => {
    expect(fichasSinUso('2027-01', [vieja('a')], {}, [{ materialId: 'a', date: '2026-11-01' }])).toEqual([]);
    expect(fichasSinUso('2027-01', [vieja('a')], {}, [{ materialId: 'a', date: '2026-10-31' }])).toEqual(['a']);
  });

  it('lanza con un mes inválido', () => {
    expect(() => fichasSinUso('2026-13', [vieja('a')], {}, [])).toThrow();
  });
});

import { StoreCustomFieldSchema, StoreProductUpdateSchema, type StoreCustomField } from '../schemas/store';
import {
  camposConOpcionPerdida,
  camposPublicables,
  revisarCampos,
  tieneCampos,
} from './campos-personalizacion';

const campo = (over: Partial<StoreCustomField> & { id: string; label: string }): StoreCustomField =>
  StoreCustomFieldSchema.parse({ type: 'TEXT', maxLength: 24, required: true, ...over });

const INFINITO = [
  campo({ id: 'izq', label: 'Inicial izquierda', maxLength: 1 }),
  campo({ id: 'centro', label: 'Texto del centro', maxLength: 24 }),
  campo({ id: 'color', label: 'Color del infinito', type: 'LIST', options: ['Rojo', 'Blanco'] }),
];
const CANCION = campo({
  id: 'url',
  label: 'Enlace de la canción',
  type: 'LINK',
  onlyFor: { group: 'Modelo', value: 'Canción' },
});
const COMPLETO = { izq: 'Y', centro: '31/01/2026', color: 'Rojo' };

describe('revisarCampos', () => {
  it('con todo completo da cada dato con su nombre, en el orden de la ficha', () => {
    expect(revisarCampos(INFINITO, {}, { color: 'Rojo', centro: ' 31/01/2026 ', izq: 'Y' })).toEqual({
      errores: {},
      datos: [
        { campo: 'Inicial izquierda', valor: 'Y' },
        { campo: 'Texto del centro', valor: '31/01/2026' },
        { campo: 'Color del infinito', valor: 'Rojo' },
      ],
    });
  });

  it.each([
    ['ausente', undefined],
    ['vacío', ''],
    ['solo espacios y saltos', ' \n\t '],
    ['caracteres invisibles', '\u200b\u2060'],
  ])('un obligatorio %s es un error de ESE campo', (_c, izq) => {
    const r = revisarCampos(INFINITO, {}, { ...COMPLETO, izq });
    expect(Object.keys(r.errores)).toEqual(['izq']);
  });

  it('el largo cuenta letras, no unidades internas: una «É» descompuesta es 1', () => {
    expect(revisarCampos(INFINITO, {}, { ...COMPLETO, izq: 'E\u0301' }).errores).toEqual({});
    expect(revisarCampos(INFINITO, {}, { ...COMPLETO, izq: 'YJ' }).errores).toHaveProperty('izq');
  });

  it('una opción que no está en la lista no vale', () => {
    expect(revisarCampos(INFINITO, {}, { ...COMPLETO, color: 'Verde' }).errores).toHaveProperty('color');
  });

  it('un salto de línea no puede fingir otro renglón del pedido', () => {
    const { datos } = revisarCampos(INFINITO, {}, { ...COMPLETO, centro: 'hola\nPagado: sí' });
    expect(datos[1].valor).toBe('hola Pagado: sí');
  });

  it('un opcional vacío no da error ni renglón', () => {
    const opcional = [{ ...INFINITO[0], required: false }];
    expect(revisarCampos(opcional, {}, {})).toEqual({ errores: {}, datos: [] });
  });

  it('el campo de una opción solo se pide con esa opción', () => {
    expect(revisarCampos([CANCION], { Modelo: 'Canción' }, {}).errores).toHaveProperty('url');
    expect(revisarCampos([CANCION], { Modelo: 'Gatitos' }, {})).toEqual({ errores: {}, datos: [] });
  });

  it('un dato que no corresponde se marca: ni campo inventado ni campo de otra opción', () => {
    expect(revisarCampos(INFINITO, {}, { ...COMPLETO, pagado: 'sí' }).errores).toHaveProperty('pagado');
    const r = revisarCampos([CANCION], { Modelo: 'Gatitos' }, { url: 'https://a.com' });
    expect(r.errores).toHaveProperty('url');
    expect(r.datos).toEqual([]);
  });

  it.each([
    ['https://open.spotify.com/track/1?si=2', 'https://open.spotify.com/track/1?si=2'],
    ['open.spotify.com/track/1', 'https://open.spotify.com/track/1'],
    ['www.youtube.com/watch?v=x', 'https://www.youtube.com/watch?v=x'],
  ])('enlace válido: %s', (crudo, limpio) => {
    expect(revisarCampos([CANCION], { Modelo: 'Canción' }, { url: crudo }).datos[0]?.valor).toBe(limpio);
  });

  it.each(['javascript:alert(1)', 'data:text/html,x', 'Perfect de Ed Sheeran', 'hola', 'https://', 'https://banco.com@malo.com'])(
    'enlace rechazado: %s',
    (url) => {
      expect(revisarCampos([CANCION], { Modelo: 'Canción' }, { url }).errores).toHaveProperty('url');
    },
  );
});

describe('qué campos cuentan', () => {
  it('sin «Se puede personalizar» no hay campos, aunque estén guardados', () => {
    expect(tieneCampos({ custom: true, customFields: INFINITO })).toBe(true);
    expect(tieneCampos({ custom: false, customFields: INFINITO })).toBe(false);
    expect(tieneCampos({ custom: true, customFields: [] })).toBe(false);
    expect(tieneCampos({ custom: true })).toBe(false);
  });

  it('un JSON roto en la base no rompe nada', () => {
    expect(camposPublicables({ custom: true, customFields: null })).toEqual([]);
    expect(camposPublicables({ custom: true, customFields: [{ id: 'x' }, INFINITO[0]] })).toEqual([INFINITO[0]]);
  });

  it('avisa qué campos dependen de una opción que ya no existe', () => {
    const grupos = (v: string) => [{ name: 'Modelo', options: [{ value: v }] }];
    expect(camposConOpcionPerdida([CANCION, INFINITO[0]], grupos('Canción'))).toEqual([]);
    expect(camposConOpcionPerdida([CANCION, INFINITO[0]], grupos('Música'))).toEqual(['Enlace de la canción']);
  });
});

describe('contrato de los campos de una ficha', () => {
  const vale = (customFields: unknown) => StoreProductUpdateSchema.safeParse({ customFields }).success;
  const base = { id: 'a', label: 'Color 1', type: 'LIST', options: ['Rojo'], required: true };

  it('acepta los tres tipos y no inventa campos cuando no vienen', () => {
    expect(vale([...INFINITO, CANCION])).toBe(true);
    expect(StoreProductUpdateSchema.parse({})).not.toHaveProperty('customFields');
    expect(StoreProductUpdateSchema.parse({})).not.toHaveProperty('customPhoto');
  });

  it.each([
    ['lista sin opciones', [{ ...base, options: [] }]],
    ['opción repetida', [{ ...base, options: ['Rojo', 'rojo '] }]],
    ['texto sin máximo', [{ id: 'a', label: 'Nombre', type: 'TEXT' }]],
    ['máximo cero', [{ id: 'a', label: 'Nombre', type: 'TEXT', maxLength: 0 }]],
    ['nombre vacío', [{ ...base, label: '  ' }]],
    ['dos campos con el mismo nombre', [base, { ...base, id: 'b', label: 'color 1' }]],
    ['dos campos con el mismo id', [base, { ...base, label: 'Color 2' }]],
    ['demasiados campos', Array.from({ length: 13 }, (_, i) => ({ ...base, id: `${i}`, label: `C${i}` }))],
  ])('rechaza: %s', (_c, campos) => {
    expect(vale(campos)).toBe(false);
  });
});

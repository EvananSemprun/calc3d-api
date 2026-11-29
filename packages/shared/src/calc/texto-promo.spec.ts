import { avisosDeTextoPromo, DATOS_DE_PROMO, rellenarTextoPromo, type ProductoParaPromo } from './texto-promo';
import { StoreProductCreateSchema } from '../schemas/store';

const URL_TIENDA = 'https://bananolab-3d.com';
const llaveros: ProductoParaPromo = {
  name: 'Llaveros personalizados',
  slug: 'llaveros-personalizados',
  priceUsd: 2.5,
  visible: true,
  priceTiers: [
    { minQty: 5, unitPriceUsd: 2.1 },
    { minQty: 10, unitPriceUsd: 1.9 },
  ],
};

describe('rellenarTextoPromo', () => {
  it('rellena nombre, precio, tramos y enlace', () => {
    expect(
      rellenarTextoPromo('🔑 {nombre} a {precio} · al mayor: {tramos} · {enlace}', llaveros, URL_TIENDA),
    ).toBe(
      '🔑 Llaveros personalizados a $2,50 · al mayor: 5 u: $2,10 · 10 u: $1,90 · https://bananolab-3d.com/producto/llaveros-personalizados',
    );
  });

  it('ordena los tramos por cantidad', () => {
    const p = { ...llaveros, priceTiers: [llaveros.priceTiers[1], llaveros.priceTiers[0]] };
    expect(rellenarTextoPromo('{tramos}', p, URL_TIENDA)).toBe('5 u: $2,10 · 10 u: $1,90');
  });

  it('un tramo viejo por porcentaje sale en precio', () => {
    const p = { ...llaveros, priceTiers: [{ minQty: 10, discountPct: 0.2 }] };
    expect(rellenarTextoPromo('{tramos}', p, URL_TIENDA)).toBe('10 u: $2,00');
  });

  it('sin tramos, {tramos} queda vacío', () => {
    expect(rellenarTextoPromo('a{tramos}b', { ...llaveros, priceTiers: [] }, URL_TIENDA)).toBe('ab');
  });

  it('un dato desconocido queda tal cual', () => {
    expect(rellenarTextoPromo('{precios}', llaveros, URL_TIENDA)).toBe('{precios}');
  });

  it('rellena el mismo dato cada vez que aparece', () => {
    expect(rellenarTextoPromo('{nombre} / {nombre}', llaveros, URL_TIENDA)).toBe(
      'Llaveros personalizados / Llaveros personalizados',
    );
  });

  it('una url con / final no duplica la barra', () => {
    expect(rellenarTextoPromo('{enlace}', llaveros, `${URL_TIENDA}/`)).toBe(
      'https://bananolab-3d.com/producto/llaveros-personalizados',
    );
  });

  it('expone los datos disponibles', () => {
    expect([...DATOS_DE_PROMO]).toEqual(['nombre', 'precio', 'tramos', 'enlace']);
  });
});

describe('avisosDeTextoPromo', () => {
  it('avisa del dato desconocido y lo nombra', () => {
    const avisos = avisosDeTextoPromo('hola {precios}', llaveros);
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{precios}');
  });

  it('avisa del enlace con la ficha en borrador', () => {
    const avisos = avisosDeTextoPromo('{enlace}', { ...llaveros, visible: false });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{enlace}');
  });

  it('avisa de {tramos} sin tramos', () => {
    const avisos = avisosDeTextoPromo('{tramos}', { ...llaveros, priceTiers: [] });
    expect(avisos).toHaveLength(1);
    expect(avisos[0]).toContain('{tramos}');
  });

  it('un texto limpio no avisa nada', () => {
    expect(avisosDeTextoPromo('{nombre} {precio} {tramos} {enlace}', llaveros)).toEqual([]);
  });
});

describe('promoText en el contrato de la ficha', () => {
  const base = { name: 'X', priceUsd: 1 };
  it('rechaza más de 2000 caracteres', () => {
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: 'a'.repeat(2001) }).success).toBe(false);
  });
  it('acepta 2000 y null', () => {
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: 'a'.repeat(2000) }).success).toBe(true);
    expect(StoreProductCreateSchema.safeParse({ ...base, promoText: null }).success).toBe(true);
  });
});

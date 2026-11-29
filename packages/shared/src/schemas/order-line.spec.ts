import { OrderLineSchema } from './api';

describe('OrderLineSchema — línea de encargo desde un producto', () => {
  it('conserva los campos de producto al parsear', () => {
    const linea = {
      description: 'Llaveros',
      quantity: 25,
      unitPrice: 1.7,
      productId: 'llav',
      options: [{ grupo: 'Modelo', valor: 'Letra B' }],
      customNote: 'THE MONEY BAG',
      priceMode: 'SUGERIDO' as const,
      unitCost: 0.36,
    };
    expect(OrderLineSchema.parse(linea)).toEqual(linea);
  });

  it('una línea vieja parsea igual que antes', () => {
    const vieja = { description: 'X', quantity: 1, unit: 'u', unitPrice: 5 };
    const r = OrderLineSchema.parse(vieja);
    expect(r).toEqual(vieja);
    expect(Object.keys(r)).not.toContain('unitCost');
  });

  it('unitCost null se conserva como null y ausente queda ausente', () => {
    const base = { description: 'X', quantity: 1, unitPrice: 5 };
    expect('unitCost' in OrderLineSchema.parse({ ...base, unitCost: null })).toBe(true);
    expect('unitCost' in OrderLineSchema.parse(base)).toBe(false);
  });

  it('rechaza valores fuera de contrato', () => {
    const base = { description: 'X', quantity: 1, unitPrice: 5 };
    expect(OrderLineSchema.safeParse({ ...base, unitCost: -1 }).success).toBe(false);
    expect(OrderLineSchema.safeParse({ ...base, priceMode: 'OTRO' }).success).toBe(false);
    expect(OrderLineSchema.safeParse({ ...base, customNote: 'a'.repeat(501) }).success).toBe(false);
    expect(OrderLineSchema.safeParse({ ...base, options: { Modelo: 'Letra B' } }).success).toBe(false);
  });
});

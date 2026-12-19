import { StoreTrabajoCreateSchema, StoreTrabajoUpdateSchema } from './store';

/**
 * Trabajos entregados (2026-12-19): la vitrina de lo que el negocio ya hizo. Se carga en
 * el panel y la tienda lo lee en vivo. Sin foto no hay trabajo: es lo único que prueba
 * que existió.
 */
const base = { titulo: 'Llaveros para una cafetería', imageKey: 'org/store/trabajos/a.png' };

describe('StoreTrabajoCreateSchema', () => {
  it('acepta lo mínimo: qué era y la foto, y nace visible y sin producto', () => {
    const r = StoreTrabajoCreateSchema.parse(base);
    expect(r.visible).toBe(true);
    expect(r.productId ?? null).toBeNull();
  });

  it('exige la foto', () => {
    expect(StoreTrabajoCreateSchema.safeParse({ titulo: 'Algo' }).success).toBe(false);
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, imageKey: '' }).success).toBe(false);
  });

  it('exige decir qué era', () => {
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, titulo: '' }).success).toBe(false);
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, titulo: '   ' }).success).toBe(false);
  });

  it('para quién, la frase y el producto son opcionales y admiten null', () => {
    const r = StoreTrabajoCreateSchema.safeParse({ ...base, paraQuien: null, frase: null, productId: null });
    expect(r.success).toBe(true);
  });

  it('acota los largos: título 120, para quién 120, frase 300', () => {
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, titulo: 'x'.repeat(121) }).success).toBe(false);
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, paraQuien: 'x'.repeat(121) }).success).toBe(false);
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, frase: 'x'.repeat(301) }).success).toBe(false);
    expect(StoreTrabajoCreateSchema.safeParse({ ...base, frase: 'x'.repeat(300) }).success).toBe(true);
  });

  it('descarta lo que no es suyo: ni posición ni organización viajan en el cuerpo', () => {
    const r = StoreTrabajoCreateSchema.parse({ ...base, position: 99, organizationId: 'otra' });
    expect(r).not.toHaveProperty('position');
    expect(r).not.toHaveProperty('organizationId');
  });

  it('el de edición es el mismo contrato: el panel manda el trabajo entero', () => {
    expect(StoreTrabajoUpdateSchema.safeParse({ titulo: 'Solo el título' }).success).toBe(false);
    expect(StoreTrabajoUpdateSchema.safeParse({ ...base, visible: false }).success).toBe(true);
  });
});

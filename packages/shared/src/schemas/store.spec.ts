import { SlugSchema, StoreBannerCreateSchema, StoreCategoryVisibilitySchema, StoreProductCreateSchema, StoreProductUpdateSchema, slugify } from './store';

/**
 * El destino del banner es superficie de seguridad: un `javascript:` en el href
 * o un destino incoherente no deben pasar el contrato.
 */
describe('StoreBannerCreateSchema', () => {
  const base = { title: 'Promo', imageKey: 'org/store/banners/x.png' };

  it('acepta un banner sin enlace', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'NONE' }).success).toBe(true);
  });

  it('acepta una URL http(s)', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'URL', linkValue: 'https://wa.me/58412' }).success).toBe(true);
  });

  it('rechaza una URL con protocolo javascript:', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'URL', linkValue: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('rechaza una URL sin protocolo', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'URL', linkValue: 'wa.me/x' }).success).toBe(false);
  });

  it('exige destino cuando el tipo no es NONE', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'CATEGORY' }).success).toBe(false);
  });

  it('rechaza destino cuando el tipo es NONE', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, linkType: 'NONE', linkValue: 'algo' }).success).toBe(false);
  });

  it('exige título e imagen', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...base, title: '', linkType: 'NONE' }).success).toBe(false);
    expect(StoreBannerCreateSchema.safeParse({ title: 'T', imageKey: '', linkType: 'NONE' }).success).toBe(false);
  });
});

/**
 * El slug es la URL pública de un producto: si `slugify` y `SlugSchema` no
 * coinciden, el panel mostraría un enlace que el backend rechaza.
 */
describe('slugify', () => {
  it('pasa un nombre normal a enlace', () => {
    expect(slugify('Llaveros de Copa del Mundial')).toBe('llaveros-de-copa-del-mundial');
  });

  it('quita tildes sin partir la palabra', () => {
    // Sin normalizar, "canción" terminaría como "cancio-n".
    expect(slugify('Canción de cuna')).toBe('cancion-de-cuna');
    expect(slugify('Diseño 3D a medida')).toBe('diseno-3d-a-medida');
    expect(slugify('ÁÉÍÓÚ Ñ')).toBe('aeiou-n');
  });

  it('colapsa separadores y no deja guiones sueltos en los bordes', () => {
    expect(slugify('  ¡Figura // Articulada!  ')).toBe('figura-articulada');
    expect(slugify('---')).toBe('');
  });

  it('lo que genera SIEMPRE pasa la validación del contrato', () => {
    const nombres = [
      'Llaveros de Copa del Mundial',
      'Soporte para móvil (PETG)',
      'Impresión 3D — servicio express',
      'Ñandú & Co.',
    ];
    for (const n of nombres) {
      expect(SlugSchema.safeParse(slugify(n)).success).toBe(true);
    }
  });

  it('rechaza enlaces con mayúsculas, espacios o símbolos', () => {
    for (const malo of ['Llaveros', 'con espacio', 'con_guion_bajo', 'acentuado-canción', '-borde']) {
      expect(SlugSchema.safeParse(malo).success).toBe(false);
    }
  });
});

describe('StoreProductCreateSchema', () => {
  it('acepta lo mínimo y aplica los valores por defecto', () => {
    const out = StoreProductCreateSchema.parse({ name: 'Llavero', priceUsd: 3 });
    expect(out).toMatchObject({
      kind: 'PHYSICAL',
      minQty: 1,
      visible: false, // nace como borrador: publicar es un acto explícito
      optionGroups: [],
    });
  });

  it('no acepta precios negativos', () => {
    expect(StoreProductCreateSchema.safeParse({ name: 'X', priceUsd: -1 }).success).toBe(false);
  });

  it('no acepta el costo: el precio de costo lo pone el servidor', () => {
    // Si `costAtPublish` entrara por el DTO, cualquiera podría escribir el costo
    // interno de un producto publicado.
    const out = StoreProductCreateSchema.parse({
      name: 'Llavero',
      priceUsd: 3,
      costAtPublish: 999,
    } as never);
    expect(out).not.toHaveProperty('costAtPublish');
  });

  it('exige al menos una opción dentro de un grupo', () => {
    const out = StoreProductCreateSchema.safeParse({
      name: 'Llavero',
      priceUsd: 3,
      optionGroups: [{ name: 'Color', options: [] }],
    });
    expect(out.success).toBe(false);
  });

  it('valida la muestra de color en formato #RRGGBB', () => {
    const conColor = (swatchHex: string) =>
      StoreProductCreateSchema.safeParse({
        name: 'Llavero',
        priceUsd: 3,
        optionGroups: [{ name: 'Color', options: [{ value: 'Rojo', swatchHex }] }],
      }).success;
    expect(conColor('#FF0000')).toBe(true);
    expect(conColor('rojo')).toBe(false);
    expect(conColor('#F00')).toBe(false);
  });

  it('un grupo acepta id, drivesPhoto, y opciones con id', () => {
    const r = StoreProductCreateSchema.safeParse({
      name: 'X',
      priceUsd: 10,
      minQty: 1,
      optionGroups: [
        {
          id: 'grp1',
          name: 'Color',
          required: true,
          drivesPhoto: true,
          options: [{ id: 'op1', value: 'Rojo', swatchHex: '#ff0000' }],
        },
      ],
    });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.optionGroups[0].drivesPhoto).toBe(true);
      expect(r.data.optionGroups[0].id).toBe('grp1');
      expect(r.data.optionGroups[0].options[0].id).toBe('op1');
    }
  });

  it('drivesPhoto por defecto es false y los ids son opcionales', () => {
    const r = StoreProductCreateSchema.safeParse({
      name: 'X',
      priceUsd: 10,
      minQty: 1,
      optionGroups: [{ name: 'Color', options: [{ value: 'Rojo' }] }],
    });
    expect(r.success && r.data.optionGroups[0].drivesPhoto).toBe(false);
  });
});

/**
 * Los TRES TIPOS de banner (2026-11-08). Cada uno exige lo suyo y prohíbe lo ajeno;
 * las prohibiciones importan tanto como las exigencias, porque un campo que el tipo no
 * usa, guardado porque el formulario lo ofrecía, después se lee como información.
 *
 * Spec: `docs/superpowers/specs/2026-11-08-tres-tipos-de-banner-design.md`.
 */
describe('StoreBannerCreateSchema — los tres tipos', () => {
  const imagen = 'org/store/banners/x.png';

  it('sin decir el tipo, es de portada: lo que ya existía sigue valiendo', () => {
    const r = StoreBannerCreateSchema.safeParse({ title: 'Promo', imageKey: imagen });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.kind).toBe('HERO');
  });

  it('el de TEXTO no lleva imagen ni categoría', () => {
    expect(StoreBannerCreateSchema.safeParse({ title: 'Envío gratis', kind: 'TEXTO' }).success).toBe(true);
    expect(StoreBannerCreateSchema.safeParse({ title: 'x', kind: 'TEXTO', imageKey: imagen }).success).toBe(false);
    expect(StoreBannerCreateSchema.safeParse({ title: 'x', kind: 'TEXTO', categoryId: 'cat1' }).success).toBe(false);
  });

  it('el de CATEGORIA exige imagen Y categoría', () => {
    const ok = { title: 'Navidad', kind: 'CATEGORIA', imageKey: imagen, categoryId: 'cat1' };
    expect(StoreBannerCreateSchema.safeParse(ok).success).toBe(true);
    expect(StoreBannerCreateSchema.safeParse({ ...ok, categoryId: undefined }).success).toBe(false);
    expect(StoreBannerCreateSchema.safeParse({ ...ok, imageKey: undefined }).success).toBe(false);
  });

  it('el de portada exige imagen y NO acepta categoría', () => {
    expect(StoreBannerCreateSchema.safeParse({ title: 'x', kind: 'HERO' }).success).toBe(false);
    expect(
      StoreBannerCreateSchema.safeParse({ title: 'x', kind: 'HERO', imageKey: imagen, categoryId: 'cat1' }).success,
    ).toBe(false);
  });

  it('el tipo y el destino son cosas distintas y conviven', () => {
    // Un banner de categoría puede además enlazar a un producto: `kind` es DÓNDE se ve,
    // `linkType` es adónde lleva. Confundirlos es el error que este test cierra.
    const r = StoreBannerCreateSchema.safeParse({
      title: 'Navidad',
      kind: 'CATEGORIA',
      imageKey: imagen,
      categoryId: 'cat1',
      linkType: 'PRODUCT',
      linkValue: 'arbol-de-navidad-con-nombres',
    });
    expect(r.success).toBe(true);
  });
});

/**
 * «Nuevo» es AUTOMÁTICA desde el 2026-11-08 (sale de `publishedAt`), así que no se puede
 * escribir a mano: habría dos insignias iguales, y la escrita seguiría ahí cuando el
 * producto deje de ser nuevo.
 */
describe('la insignia «Nuevo» no se escribe a mano', () => {
  const base = { name: 'Árbol', kind: 'PHYSICAL' as const, priceUsd: 8, custom: false, visible: false };

  it('rechaza «Nuevo», sin importar mayúsculas ni espacios', () => {
    for (const v of ['Nuevo', 'nuevo', 'NUEVO', '  Nuevo  ']) {
      expect(StoreProductCreateSchema.safeParse({ ...base, badge: v }).success).toBe(false);
    }
  });

  it('acepta cualquier otra, y también ninguna', () => {
    expect(StoreProductCreateSchema.safeParse({ ...base, badge: 'Más vendido' }).success).toBe(true);
    expect(StoreProductCreateSchema.safeParse({ ...base, badge: 'Nuevo precio' }).success).toBe(true);
    expect(StoreProductCreateSchema.safeParse({ ...base, badge: null }).success).toBe(true);
    expect(StoreProductCreateSchema.safeParse(base).success).toBe(true);
  });
});

/**
 * EL FONDO DEL HERO (2026-11-12).
 *
 * Es OTRA imagen que `imageKey`: aquella es el arte al costado del texto —el que
 * reemplaza al banano— y ésta es la grande que se ve detrás, a todo el ancho. Lo que el
 * contrato decide es QUIÉN puede llevarla y cuándo un banner se queda sin ninguna.
 */
describe('StoreBannerCreateSchema — el fondo del hero', () => {
  const hero = { title: 'Navidad', kind: 'HERO' as const, linkType: 'NONE' as const };

  it('el hero admite solo el fondo: el título va sobre la foto', () => {
    const r = StoreBannerCreateSchema.safeParse({ ...hero, backgroundKey: 'org/store/banners/f.png' });
    expect(r.success).toBe(true);
  });

  it('el hero admite solo el arte, como funcionaba antes', () => {
    expect(StoreBannerCreateSchema.safeParse({ ...hero, imageKey: 'org/store/banners/a.png' }).success).toBe(true);
  });

  it('y admite las dos', () => {
    const r = StoreBannerCreateSchema.safeParse({
      ...hero,
      imageKey: 'org/store/banners/a.png',
      backgroundKey: 'org/store/banners/f.png',
    });
    expect(r.success).toBe(true);
  });

  it('pero NO admite un hero sin ninguna imagen', () => {
    // Sería un título flotando sobre el fondo liso de siempre: peor que el hero de marca
    // que viene a reemplazar.
    const r = StoreBannerCreateSchema.safeParse(hero);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0].message).toMatch(/fondo/i);
  });

  it('el fondo es SOLO del hero: una categoría lo rechaza', () => {
    // En una categoría la imagen YA es el banner entero; un fondo ahí no tiene dónde ir.
    const r = StoreBannerCreateSchema.safeParse({
      title: 'Oferta',
      kind: 'CATEGORIA',
      categoryId: 'c1',
      imageKey: 'org/store/banners/a.png',
      backgroundKey: 'org/store/banners/f.png',
      linkType: 'NONE',
    });
    expect(r.success).toBe(false);
  });

  it('un banner de TEXTO tampoco lleva fondo', () => {
    const r = StoreBannerCreateSchema.safeParse({
      title: 'Envíos a todo el país',
      kind: 'TEXTO',
      backgroundKey: 'org/store/banners/f.png',
      linkType: 'NONE',
    });
    expect(r.success).toBe(false);
  });

  it('la categoría SIGUE exigiendo su imagen', () => {
    // El hermano alcanzable: aflojar la regla del hero no puede aflojar la de al lado.
    const r = StoreBannerCreateSchema.safeParse({
      title: 'Oferta',
      kind: 'CATEGORIA',
      categoryId: 'c1',
      linkType: 'NONE',
    });
    expect(r.success).toBe(false);
  });
});

/** Prender o apagar una categoría (2026-12-01): el cuerpo es SOLO `visible`, obligatorio. */
describe('StoreCategoryVisibilitySchema', () => {
  it('acepta prender y apagar', () => {
    expect(StoreCategoryVisibilitySchema.parse({ visible: true })).toEqual({ visible: true });
    expect(StoreCategoryVisibilitySchema.parse({ visible: false })).toEqual({ visible: false });
  });
  it('sin `visible` no hay qué hacer: se rechaza', () => {
    expect(StoreCategoryVisibilitySchema.safeParse({}).success).toBe(false);
  });
  it('un texto no es un booleano', () => {
    expect(StoreCategoryVisibilitySchema.safeParse({ visible: 'true' }).success).toBe(false);
  });
  it('descarta lo que no es suyo (no se cuela un organizationId)', () => {
    expect(StoreCategoryVisibilitySchema.parse({ visible: true, organizationId: 'otra' })).toEqual({ visible: true });
  });
});

describe('personalización obligatoria', () => {
  const base = { name: 'Infinito', priceUsd: 15 };

  it('acepta la casilla y el texto de ayuda, recortado', () => {
    const r = StoreProductCreateSchema.parse({ ...base, customRequired: true, customHint: '  Ej.: Y y J ' });
    expect(r).toMatchObject({ customRequired: true, customHint: 'Ej.: Y y J' });
  });

  it('un cuerpo que no los trae sigue siendo válido y no los inventa', () => {
    const r = StoreProductUpdateSchema.parse({ name: 'Infinito' });
    expect(r).not.toHaveProperty('customRequired');
    expect(r).not.toHaveProperty('customHint');
  });

  it('la ayuda tiene tope de 200 caracteres', () => {
    expect(StoreProductUpdateSchema.safeParse({ customHint: 'x'.repeat(200) }).success).toBe(true);
    expect(StoreProductUpdateSchema.safeParse({ customHint: 'x'.repeat(201) }).success).toBe(false);
  });
});

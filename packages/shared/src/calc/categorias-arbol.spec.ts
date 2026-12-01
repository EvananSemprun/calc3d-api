import { arbolDeCategorias, categoriaConSusHijas, descendientesDe, etiquetaDeHija, CategoriaPlana } from './categorias-arbol';

const cat = (id: string, name: string, position: number, parentId?: string | null): CategoriaPlana => ({
  id,
  name,
  slug: id,
  position,
  parentId,
});

describe('arbolDeCategorias', () => {
  it('anida cada hija bajo su madre, en orden de position y después por nombre', () => {
    const arbol = arbolDeCategorias([
      cat('h3', 'Zeta', 1, 'm1'),
      cat('m2', 'Hogar', 1),
      cat('h1', 'Árboles', 1, 'm1'),
      cat('h2', 'Bases', 0, 'm1'),
      cat('m1', 'Decoración', 0),
    ]);
    expect(arbol.map((n) => n.categoria.id)).toEqual(['m1', 'm2']);
    expect(arbol[0].hijas.map((h) => h.id)).toEqual(['h2', 'h1', 'h3']);
    expect(arbol[1].hijas).toEqual([]);
  });

  it('una categoría cuya madre no existe en la lista sube a la raíz', () => {
    const arbol = arbolDeCategorias([cat('a', 'A', 0), cat('huerfana', 'H', 1, 'no-existe')]);
    expect(arbol.map((n) => n.categoria.id)).toEqual(['a', 'huerfana']);
  });

  it('ignora un parentId que apunta a sí misma', () => {
    const arbol = arbolDeCategorias([cat('a', 'A', 0, 'a')]);
    expect(arbol).toHaveLength(1);
    expect(arbol[0].categoria.id).toBe('a');
    expect(arbol[0].hijas).toEqual([]);
  });

  const total = (arbol: ReturnType<typeof arbolDeCategorias>) =>
    arbol.reduce((n, x) => n + 1 + x.hijas.length, 0);

  it('una nieta (madre que a su vez tiene madre) sube a la raíz y no se pierde', () => {
    const entrada = [cat('m', 'M', 0), cat('h', 'H', 0, 'm'), cat('n', 'N', 1, 'h')];
    const arbol = arbolDeCategorias(entrada);
    expect(total(arbol)).toBe(entrada.length);
    expect(arbol.map((x) => x.categoria.id)).toEqual(['m', 'n']);
    expect(arbol[0].hijas.map((h) => h.id)).toEqual(['h']);
  });

  it('un ciclo de dos no pierde ninguna categoría', () => {
    const entrada = [cat('a', 'A', 0, 'b'), cat('b', 'B', 1, 'a')];
    const arbol = arbolDeCategorias(entrada);
    expect(total(arbol)).toBe(entrada.length);
    expect(arbol.map((x) => x.categoria.id)).toEqual(['a', 'b']);
  });

  it('devuelve [] con una lista vacía', () => {
    expect(arbolDeCategorias([])).toEqual([]);
  });
});

describe('descendientesDe', () => {
  const lista = [cat('m', 'M', 0), cat('h2', 'B', 1, 'm'), cat('h1', 'A', 1, 'm'), cat('otra', 'O', 1)];

  it('devuelve las hijas directas de una madre', () => {
    expect(descendientesDe(lista, 'm').map((c) => c.id)).toEqual(['h1', 'h2']);
  });
  it('devuelve [] para una hoja', () => {
    expect(descendientesDe(lista, 'h1')).toEqual([]);
  });
  it('devuelve [] si el id no existe', () => {
    expect(descendientesDe(lista, 'zzz')).toEqual([]);
  });
});

describe('etiquetaDeHija', () => {
  const lista = [
    cat('j', 'Juguetes', 0),
    cat('aj', 'Autos', 0, 'j'),
    cat('l', 'Llaveros', 1),
    cat('al', 'Autos', 0, 'l'),
    cat('mu', 'Muñecas', 1, 'j'),
  ];
  const arbol = arbolDeCategorias(lista);
  const etiqueta = (madreId: string, id: string) =>
    etiquetaDeHija(arbol, lista.find((c) => c.id === madreId)!, lista.find((c) => c.id === id)!);

  it('⚠️ con el nombre repetido en otra madre, agrega la madre entre paréntesis', () => {
    expect(etiqueta('j', 'aj')).toBe('  Autos (Juguetes)');
    expect(etiqueta('l', 'al')).toBe('  Autos (Llaveros)');
  });
  it('con el nombre único queda limpio, solo con la sangría', () => {
    expect(etiqueta('j', 'mu')).toBe('  Muñecas');
  });
  it('ignora mayúsculas al detectar el repetido', () => {
    const l2 = [cat('j', 'J', 0), cat('a', 'AUTOS', 0, 'j'), cat('k', 'K', 1), cat('b', 'autos', 0, 'k')];
    const a2 = arbolDeCategorias(l2);
    expect(etiquetaDeHija(a2, l2[0], l2[1])).toBe('  AUTOS (J)');
  });
});

/**
 * Prender o apagar una categoría (2026-12-01) actúa sobre ella Y sus hijas: es la
 * MISMA lista la que usa el servidor para escribir y el panel para avisar antes.
 */
describe('categoriaConSusHijas', () => {
  const lista = [
    cat('nav', 'Navidad', 0),
    cat('arb', 'Árboles', 0, 'nav'),
    cat('ado', 'Adornos', 1, 'nav'),
    cat('zel', 'Zelda', 1),
    cat('esc', 'Escudos', 0, 'zel'),
  ];

  it('una madre se lleva a sus hijas, y a nadie más', () => {
    expect(categoriaConSusHijas(lista, 'nav').sort()).toEqual(['ado', 'arb', 'nav']);
  });
  it('una hija es solo ella', () => {
    expect(categoriaConSusHijas(lista, 'arb')).toEqual(['arb']);
  });
  it('una sin hijas es solo ella', () => {
    expect(categoriaConSusHijas([cat('sola', 'Sola', 0)], 'sola')).toEqual(['sola']);
  });
  it('un id que no está en la lista no devuelve nada', () => {
    expect(categoriaConSusHijas(lista, 'otra')).toEqual([]);
  });
});

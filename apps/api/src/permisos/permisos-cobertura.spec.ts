import { ACCIONES, puede, type Accion, type Rol } from '@calc3d/shared';
import { PERMISO_KEY, PUBLICA_KEY } from './decoradores';
import { rutasDelProyecto, type Ruta } from './test/rutas-del-proyecto';

/**
 * COBERTURA: toda ruta que escribe declara su permiso.
 *
 * En runtime el guard ya niega lo que no está anotado; esto hace que además se
 * note ANTES, con el nombre de la ruta. Y fija a mano qué puede escribir cada
 * rol: anotar una ruta con una acción más floja de la cuenta cambia esta lista.
 */
const meta = <T>(clave: string, r: Ruta): T | undefined =>
  Reflect.getMetadata(clave, r.handler) ?? Reflect.getMetadata(clave, r.controller);
const nombre = (r: Ruta) => `${r.verbo} ${r.path}`;

const ESCRIBEN = rutasDelProyecto().filter((r) => r.verbo !== 'GET' && !meta(PUBLICA_KEY, r));
const accionDe = (r: Ruta) => meta<Accion>(PERMISO_KEY, r);
const puedeEscribir = (rol: Rol) =>
  ESCRIBEN.filter((r) => puede(rol, accionDe(r) as Accion))
    .map(nombre)
    .sort();

describe('Toda escritura tiene dueño', () => {
  it('el análisis encuentra las rutas que escriben', () => {
    expect(ESCRIBEN.length).toBeGreaterThan(100);
  });

  it('ninguna ruta que escribe quedó sin @Permiso', () => {
    expect(ESCRIBEN.filter((r) => !accionDe(r)).map(nombre)).toEqual([]);
  });

  it('el Lector solo puede calcular y editar su perfil', () => {
    expect(puedeEscribir('READER')).toEqual(['PATCH /users/me', 'POST /calc']);
  });

  it('el Operador puede escribir exactamente en estas rutas', () => {
    expect(puedeEscribir('OPERATOR')).toEqual(
      [
        'PATCH /users/me',
        'POST /calc',
        'POST /clients',
        'PATCH /clients/:id',
        'POST /generator/pass',
        'POST /orders',
        'PATCH /orders/:id',
        'POST /orders/:id/payments',
        'POST /sales',
        'POST /store/products',
        'PATCH /store/products/:id',
        'POST /store/products/:id/images',
        'POST /store/products/:id/images/upload-url',
        'PATCH /store/products/:id/images/reorder',
        'DELETE /store/products/:id/images/:imageId',
        'POST /store/requests/:id/confirm',
      ].sort(),
    );
  });

  it('el Dueño puede en todas', () => {
    expect(puedeEscribir('OWNER')).toHaveLength(ESCRIBEN.length);
  });

  it('una acción que ninguna ruta usa es una regla que no protege nada', () => {
    // Estas no salen del guard: las aplica el servicio mirando los campos, o
    // son de una sección que solo ve el Dueño.
    const porOtraPuerta: Accion[] = [
      'orders.cancel',
      'orders.editClosed',
      'store.product.pricePublished',
      'activity.view',
      'users.manage',
      'tokens.manage',
    ];
    const usadas = new Set([...ESCRIBEN.map(accionDe), ...porOtraPuerta]);
    expect(ACCIONES.filter((a) => !usadas.has(a))).toEqual([]);
  });
});

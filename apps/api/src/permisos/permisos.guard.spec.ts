import { Delete, ForbiddenException, Get, Patch, Post, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Rol } from '@calc3d/shared';
import { PermisosGuard } from './permisos.guard';
import { Permiso, Publica, SinToken, SoloDueno } from './decoradores';

/** El guard REAL con decoradores de verdad: lo único armado a mano es el contexto. */
class Rutas {
  @Get() ver() {}
  @SoloDueno() @Get() verSoloDueno() {}
  @SinToken() @Get() quienSoy() {}
  @Permiso('orders.create') @Post() crear() {}
  @Permiso('orders.delete') @Delete() borrar() {}
  @Permiso('calc.preview') @Post() calcular() {}
  @Patch() olvidada() {}
  @Publica() @Post() publica() {}
}

@SoloDueno()
class Usuarios {
  @Permiso('users.manage') @Post() crear() {}
}

const guard = new PermisosGuard(new Reflector());

function llamar(
  clase: new () => object,
  metodo: string,
  verbo: string,
  user: { role: Rol; actorType?: 'USER' | 'API_TOKEN' } | undefined,
) {
  const ctx = {
    getHandler: () => (clase.prototype as Record<string, unknown>)[metodo],
    getClass: () => clase,
    switchToHttp: () => ({
      getRequest: () => ({ method: verbo, user: user && { actorType: 'USER', ...user } }),
    }),
  } as unknown as ExecutionContext;
  return () => guard.canActivate(ctx);
}
const negado = (mensaje: string) => new ForbiddenException(mensaje);

describe('PermisosGuard', () => {
  it('un Lector no crea encargos, y el mensaje le dice por qué', () => {
    expect(llamar(Rutas, 'crear', 'POST', { role: 'READER' })).toThrow(
      negado('Tu rol (Lector) no puede crear encargos.'),
    );
  });

  it('un Operador crea pero no borra', () => {
    expect(llamar(Rutas, 'crear', 'POST', { role: 'OPERATOR' })()).toBe(true);
    expect(llamar(Rutas, 'borrar', 'DELETE', { role: 'OPERATOR' })).toThrow(
      negado('Tu rol (Operador) no puede borrar encargos.'),
    );
  });

  it('el Dueño borra', () => {
    expect(llamar(Rutas, 'borrar', 'DELETE', { role: 'OWNER' })()).toBe(true);
  });

  it('una ruta que escribe y nadie anotó se niega, incluso al Dueño', () => {
    expect(llamar(Rutas, 'olvidada', 'PATCH', { role: 'OWNER' })).toThrow(
      negado('Esta acción no tiene permiso declarado.'),
    );
  });

  it('ver es libre para los tres roles', () => {
    for (const role of ['OWNER', 'OPERATOR', 'READER'] as const) {
      expect(llamar(Rutas, 'ver', 'GET', { role })()).toBe(true);
    }
  });

  it('lo que es solo del Dueño no lo ve nadie más', () => {
    expect(llamar(Rutas, 'verSoloDueno', 'GET', { role: 'OWNER' })()).toBe(true);
    for (const role of ['OPERATOR', 'READER'] as const) {
      expect(llamar(Rutas, 'verSoloDueno', 'GET', { role })).toThrow(
        negado('Esta sección es solo del Dueño.'),
      );
    }
    expect(llamar(Usuarios, 'crear', 'POST', { role: 'OPERATOR' })).toThrow(ForbiddenException);
  });

  it('una ruta pública pasa sin nadie', () => {
    expect(llamar(Rutas, 'publica', 'POST', undefined)()).toBe(true);
  });

  it('sin usuario en el request se niega: no hay a quién preguntarle el rol', () => {
    expect(llamar(Rutas, 'ver', 'GET', undefined)).toThrow();
  });
});

describe('Un token de API solo lee', () => {
  const token = { role: 'READER' as const, actorType: 'API_TOKEN' as const };

  it('GET pasa', () => {
    expect(llamar(Rutas, 'ver', 'GET', token)()).toBe(true);
  });

  it('no calcula, aunque un Lector sí pueda: es un POST', () => {
    expect(llamar(Rutas, 'calcular', 'POST', { role: 'READER' })()).toBe(true);
    expect(llamar(Rutas, 'calcular', 'POST', token)).toThrow(
      negado('Un token de solo lectura no puede escribir.'),
    );
  });

  it('no escribe aunque le pusieran un rol que sí puede', () => {
    expect(llamar(Rutas, 'borrar', 'DELETE', { ...token, role: 'OWNER' })).toThrow(ForbiddenException);
  });

  it('no ve lo del Dueño ni «quién soy»', () => {
    expect(llamar(Rutas, 'verSoloDueno', 'GET', { ...token, role: 'OWNER' })).toThrow(ForbiddenException);
    expect(llamar(Rutas, 'quienSoy', 'GET', token)).toThrow(ForbiddenException);
    expect(llamar(Rutas, 'quienSoy', 'GET', { role: 'READER' })()).toBe(true);
  });
});

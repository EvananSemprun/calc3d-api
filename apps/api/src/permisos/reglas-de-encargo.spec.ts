import { ForbiddenException } from '@nestjs/common';
import { exigirAbonoPermitido, exigirReglasDeEncargo } from './reglas-de-encargo';

const prohibido = (mensaje: string) => new ForbiddenException(mensaje);

describe('Reglas de un encargo por rol', () => {
  it('el Operador no cancela, ni editando ni creándolo ya cancelado', () => {
    const error = prohibido('Tu rol (Operador) no puede cancelar encargos.');
    expect(() => exigirReglasDeEncargo('OPERATOR', { status: 'QUOTED' }, { status: 'CANCELLED' })).toThrow(error);
    expect(() => exigirReglasDeEncargo('OPERATOR', null, { status: 'CANCELLED' })).toThrow(error);
  });

  it('el Operador mueve un encargo abierto hasta entregado', () => {
    expect(() =>
      exigirReglasDeEncargo('OPERATOR', { status: 'QUOTED' }, { status: 'DELIVERED' }),
    ).not.toThrow();
  });

  it.each(['DELIVERED', 'CANCELLED'] as const)('el Operador no toca uno %s', (status) => {
    const error = prohibido('Un encargo entregado o cancelado solo lo edita el Dueño.');
    expect(() => exigirReglasDeEncargo('OPERATOR', { status }, {})).toThrow(error);
    // Reabrirlo también es editarlo.
    expect(() => exigirReglasDeEncargo('OPERATOR', { status }, { status: 'READY' })).toThrow(error);
  });

  it('el Dueño hace todo lo anterior', () => {
    expect(() => exigirReglasDeEncargo('OWNER', { status: 'DELIVERED' }, { status: 'CANCELLED' })).not.toThrow();
    expect(() => exigirReglasDeEncargo('OWNER', null, { status: 'CANCELLED' })).not.toThrow();
    expect(() => exigirAbonoPermitido('OWNER', { status: 'CANCELLED' })).not.toThrow();
  });

  it('el Operador cobra uno entregado, pero no uno cancelado', () => {
    expect(() => exigirAbonoPermitido('OPERATOR', { status: 'DELIVERED' })).not.toThrow();
    expect(() => exigirAbonoPermitido('OPERATOR', { status: 'CANCELLED' })).toThrow(
      prohibido('Un encargo cancelado solo lo cobra el Dueño.'),
    );
  });
});

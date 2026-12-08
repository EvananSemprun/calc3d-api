import { clientesNuevosDelMes, llegadaDeCliente, type ActividadDeCliente } from './clientes-nuevos';

/** Un instante real (createdAt), en UTC. */
const instante = (iso: string) => new Date(iso);
/** Una fecha de negocio guardada a medianoche UTC (deliveryDate, Sale.date). */
const dia = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const cliente = (
  name: string,
  orders: ActividadDeCliente['orders'] = [],
  sales: ActividadDeCliente['sales'] = [],
): ActividadDeCliente => ({ clientId: `id-${name}`, name, orders, sales });

describe('llegadaDeCliente', () => {
  it('cuenta por la CREACIÓN del encargo, no por su entrega', () => {
    // El caso real del #46: creado en noviembre, se entrega el 31 de diciembre.
    const c = cliente('tio jen', [
      { code: 46, createdAt: instante('2026-11-09T12:32:00Z'), deliveryDate: dia('2026-12-31') },
    ]);
    expect(llegadaDeCliente(c)).toEqual({ clientId: 'id-tio jen', name: 'tio jen', day: '2026-11-09', orderCode: 46 });
  });

  it('el día de creación es el de VENEZUELA: a las 20:28 del 30/11 todavía es noviembre', () => {
    // El #62: 2026-12-01 00:28 en UTC es 2026-11-30 20:28 en Caracas.
    const c = cliente('Nellys', [
      { code: 62, createdAt: instante('2026-12-01T00:28:00Z'), deliveryDate: dia('2026-12-02') },
    ]);
    expect(llegadaDeCliente(c)?.day).toBe('2026-11-30');
  });

  it('un encargo importado (cargado DESPUÉS de entregado) llega el día de su entrega', () => {
    // Los encargos del Excel se crearon el 07/09 con entregas de febrero a agosto.
    // Un encargo no se entrega antes de existir: ahí la entrega es la mejor prueba.
    const c = cliente('Del Excel', [
      { code: 3, createdAt: instante('2026-09-07T18:42:00Z'), deliveryDate: dia('2026-03-14') },
    ]);
    expect(llegadaDeCliente(c)?.day).toBe('2026-03-14');
  });

  it('un encargo sin fecha de entrega cuenta por su creación', () => {
    const c = cliente('Sin fecha', [{ code: 47, createdAt: instante('2026-11-11T13:38:00Z'), deliveryDate: null }]);
    expect(llegadaDeCliente(c)?.day).toBe('2026-11-11');
  });

  it('una venta de mostrador también es llegada, y no trae número de encargo', () => {
    const c = cliente(
      'Mostrador',
      [{ code: 70, createdAt: instante('2026-12-10T15:00:00Z'), deliveryDate: dia('2026-12-12') }],
      [{ date: dia('2026-11-20') }],
    );
    expect(llegadaDeCliente(c)).toMatchObject({ day: '2026-11-20', orderCode: null });
  });

  it('gana el PRIMER encargo, no el último', () => {
    const c = cliente('Recurrente', [
      { code: 66, createdAt: instante('2026-12-05T00:51:00Z'), deliveryDate: dia('2026-12-07') },
      { code: 30, createdAt: instante('2026-10-02T15:00:00Z'), deliveryDate: dia('2026-10-05') },
    ]);
    expect(llegadaDeCliente(c)).toMatchObject({ day: '2026-10-02', orderCode: 30 });
  });

  it('el mismo día, un encargo gana sobre una venta (tiene número que mostrar)', () => {
    const c = cliente(
      'Empate',
      [{ code: 9, createdAt: instante('2026-12-03T15:00:00Z'), deliveryDate: dia('2026-12-06') }],
      [{ date: dia('2026-12-03') }],
    );
    expect(llegadaDeCliente(c)?.orderCode).toBe(9);
  });

  it('sin encargos ni ventas, no llegó nunca', () => {
    expect(llegadaDeCliente(cliente('Nadie'))).toBeNull();
  });
});

describe('clientesNuevosDelMes', () => {
  // Los encargos de noviembre y diciembre de 2026 tal como están en producción.
  const reales = [
    cliente('tio jen', [{ code: 46, createdAt: instante('2026-11-09T12:32:00Z'), deliveryDate: dia('2026-12-31') }]),
    cliente('The Money Bag', [{ code: 60, createdAt: instante('2026-11-29T01:40:00Z'), deliveryDate: dia('2026-12-02') }]),
    cliente('Nellys Vargas', [{ code: 62, createdAt: instante('2026-11-30T22:28:00Z'), deliveryDate: dia('2026-12-02') }]),
    cliente('Adrian Oropeza', [{ code: 63, createdAt: instante('2026-12-02T21:18:00Z'), deliveryDate: dia('2026-12-05') }]),
    cliente('Hechicero', [{ code: 64, createdAt: instante('2026-12-02T21:57:00Z'), deliveryDate: dia('2026-12-11') }]),
    cliente('Sra. María (Top Level)', [{ code: 65, createdAt: instante('2026-12-05T00:48:00Z'), deliveryDate: dia('2026-12-07') }]),
    cliente('Toplevel', [
      { code: 20, createdAt: instante('2026-10-01T15:00:00Z'), deliveryDate: dia('2026-10-03') },
      { code: 66, createdAt: instante('2026-12-05T00:51:00Z'), deliveryDate: dia('2026-12-07') },
    ]),
    cliente('Dunia Bettina Flores', [{ code: 67, createdAt: instante('2026-12-05T00:55:00Z'), deliveryDate: dia('2026-12-07') }]),
    cliente('Maria Carolina Medina', [{ code: 68, createdAt: instante('2026-12-05T13:53:00Z'), deliveryDate: dia('2026-12-08') }]),
  ];

  it('diciembre 2026 da los 5 que llegaron en diciembre, no 8', () => {
    const nuevos = clientesNuevosDelMes(reales, '2026-12');
    expect(nuevos.map((n) => n.orderCode)).toEqual([63, 64, 65, 67, 68]);
    expect(nuevos.map((n) => n.name)).toEqual([
      'Adrian Oropeza',
      'Hechicero',
      'Sra. María (Top Level)',
      'Dunia Bettina Flores',
      'Maria Carolina Medina',
    ]);
  });

  it('los que se crearon en noviembre cuentan en noviembre (su hermano alcanzable)', () => {
    expect(clientesNuevosDelMes(reales, '2026-11').map((n) => n.orderCode)).toEqual([46, 60, 62]);
  });

  it('un cliente que vuelve a comprar no es nuevo otra vez', () => {
    expect(clientesNuevosDelMes(reales, '2026-12').some((n) => n.name === 'Toplevel')).toBe(false);
    expect(clientesNuevosDelMes(reales, '2026-10').map((n) => n.name)).toEqual(['Toplevel']);
  });

  it('va ordenado por día de llegada', () => {
    const dias = clientesNuevosDelMes(reales, '2026-12').map((n) => n.day);
    expect(dias).toEqual([...dias].sort());
  });
});

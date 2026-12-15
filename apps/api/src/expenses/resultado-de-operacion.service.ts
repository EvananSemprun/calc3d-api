import { Injectable } from '@nestjs/common';
import { type ResultadoDeOperacion } from '@calc3d/shared';
import { round2 } from '../cash/helpers-de-caja';
import { ConsumoService } from '../filament/consumo.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * EL «RESULTADO DE LA OPERACIÓN» QUE DIBUJA EL DASHBOARD.
 *
 * Es la MISMA cuenta que `PrintersService.recovery` (ingresos = ventas + abonos,
 * gastos operativos = gastos que no son inversión menos el filamento que sigue
 * en el estante), pero sobre un rango. El filamento sale de `ConsumoService`:
 * acá no se calcula ningún consumo, porque con dos definiciones volveríamos a
 * tener dos ganancias distintas en la misma app.
 *
 * ⚠️ UN RANGO PARCIAL NO PRORRATEA. El consumo se conoce por meses cerrados
 * ENTEROS; los días sueltos no tienen consumo atribuible y prorratearlo sería
 * estimar. Cuentan 0 de filamento (ni las compras de ese tramo como gasto, ni
 * consumo) y se marca `tramosSueltos` para que la pantalla lo diga.
 */
@Injectable()
export class ResultadoDeOperacionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly consumo: ConsumoService,
  ) {}

  async resultado(organizationId: string, from?: string, to?: string): Promise<ResultadoDeOperacion> {
    // Las fechas date-only son UTC en ambos extremos: `to` cubre el día entero.
    const gte = from ? new Date(from) : undefined;
    const lte = to ? new Date(`${to}T23:59:59.999Z`) : undefined;
    const date = gte || lte ? { date: { ...(gte && { gte }), ...(lte && { lte }) } } : {};

    const [ventas, abonos, gastos, detalle] = await Promise.all([
      this.prisma.sale.findMany({ where: { organizationId, ...date }, select: { amount: true } }),
      this.prisma.payment.findMany({ where: { organizationId, ...date }, select: { amount: true } }),
      this.prisma.expense.findMany({ where: { organizationId, isInvestment: false, ...date }, select: { amount: true } }),
      // `hasta` entra como día (medianoche UTC): `ConsumoService` lo toma inclusivo.
      this.consumo.detalleDeRango(organizationId, from ? new Date(from) : null, to ? new Date(to) : null),
    ]);

    const ingresos = round2(
      ventas.reduce((s, v) => s + Number(v.amount), 0) + abonos.reduce((s, p) => s + Number(p.amount), 0),
    );
    const gastosOperativos = round2(gastos.reduce((s, g) => s + Number(g.amount), 0) - detalle.filamentoEnEstante);

    return {
      ingresos,
      gastosOperativos,
      utilidad: round2(ingresos - gastosOperativos),
      filamentoEnEstante: detalle.filamentoEnEstante,
      mesesCompletos: detalle.mesesCompletos,
      tramosSueltos: detalle.mesesSinContar.length > 0,
      mesesSinContar: detalle.mesesSinContar,
      compradoSinContar: detalle.compradoSinContar,
      ultimoCierre: detalle.ultimoCierre,
      mesesConConsumoNegativo: detalle.mesesConConsumoNegativo,
      ajustePorMedicion: detalle.ajustePorMedicion,
    };
  }
}

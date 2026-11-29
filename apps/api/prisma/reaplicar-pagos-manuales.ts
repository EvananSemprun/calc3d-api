/**
 * REAPLICA LOS PAGOS A LA CONTRAPARTE CARGADOS A MANO QUE QUEDARON SIN
 * `DebtApplication` (bug del 2026-11-28).
 *
 * Hasta ese día `CashService.addMovement` creaba el movimiento y nunca lo
 * repartía contra la deuda: un «Pago a …» cargado desde Caja → Movimiento
 * quedaba ENTERO como retiro y la deuda no bajaba. El arreglo hace que los
 * pagos NUEVOS se repartan; este script repara los que ya existen, por el
 * MISMO camino (`applyPayment` sobre `obligacionesDe(datos, contraparte,
 * fecha)` y el orden de `Settings`).
 *
 * Qué toca: SOLO movimientos `WITHDRAWAL`, `source = MANUAL`, con contraparte
 * y sin NINGUNA aplicación. Los procesa del más viejo al más nuevo y vuelve a
 * cargar los datos después de cada uno, para que el segundo vea lo que aplicó
 * el primero. Lo que sobra queda como retiro (no se escribe nada por eso).
 *
 * Es IDEMPOTENTE: un movimiento que ya tiene aplicaciones no se vuelve a
 * tocar, así que correrlo dos veces no duplica nada.
 *
 * Uso (desde `apps/api`), con `DATABASE_URL` apuntando a la base que toque:
 *   npx ts-node --transpile-only prisma/reaplicar-pagos-manuales.ts            # ENSAYO: no escribe
 *   npx ts-node --transpile-only prisma/reaplicar-pagos-manuales.ts --aplicar  # escribe
 *
 * ⚠️ Contra producción: `pg_dump` ANTES, ensayo, y el OK del dueño.
 */
import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { applyPayment } from '@calc3d/shared';
import { cargarDatosDeCaja, obligacionesDe } from '../src/cash/datos-de-caja';
import { columnasDeObligacion, dia, n } from '../src/cash/helpers-de-caja';

const APLICAR = process.argv.includes('--aplicar');
const prisma = new PrismaClient();

async function main() {
  console.log(APLICAR ? '== APLICANDO ==' : '== ENSAYO (no escribe nada; --aplicar para escribir) ==');

  const organizaciones = await prisma.organization.findMany({ select: { id: true, name: true } });
  for (const org of organizaciones) {
    const pendientes = await prisma.ownerMovement.findMany({
      where: {
        organizationId: org.id,
        kind: 'WITHDRAWAL',
        source: 'MANUAL',
        applications: { none: {} },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    if (!pendientes.length) continue;
    console.log(`\nOrganización ${org.name}: ${pendientes.length} pago(s) sin aplicar`);

    for (const m of pendientes) {
      const d = await cargarDatosDeCaja(prisma as never, org.id);
      const plan = applyPayment(obligacionesDe(d, m.counterpartyId, dia(m.date)), n(m.amount), d.order);
      console.log(`- ${dia(m.date)} $${n(m.amount)} «${m.concept}» (${m.id})`);
      for (const a of plan.applications) console.log(`    → ${a.source} ${a.sourceId}: $${a.amount}`);
      console.log(`    retiro (excedente): $${plan.leftover}`);

      if (APLICAR && plan.applications.length) {
        await prisma.$transaction(async (tx) => {
          // Revalida dentro de la transacción: si alguien lo aplicó mientras
          // tanto, no se duplica.
          const ya = await tx.debtApplication.count({ where: { paymentId: m.id } });
          if (ya) throw new Error(`El movimiento ${m.id} ya tiene aplicaciones: se corta sin escribir`);
          await tx.debtApplication.createMany({
            data: plan.applications.map((a) => ({
              organizationId: org.id,
              paymentId: m.id,
              amount: a.amount,
              ...columnasDeObligacion(a.source, a.sourceId),
            })),
          });
        });
        console.log('    ✔ escrito');
      }
    }
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());

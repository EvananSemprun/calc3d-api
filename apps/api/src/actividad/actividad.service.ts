import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { Accion, ActividadPage, ActividadQueryDto } from '@calc3d/shared';
import { PrismaService } from '../prisma/prisma.service';

const POR_PAGINA = 50;
const UN_DIA_MS = 24 * 60 * 60_000;

/** `createdAt` es un instante: el día pedido es el de Venezuela (UTC-4 todo el año). */
const inicioDelDia = (dia: string) => new Date(`${dia}T00:00:00-04:00`);

@Injectable()
export class ActividadService {
  constructor(private readonly prisma: PrismaService) {}

  registrar(data: Prisma.ActivityLogUncheckedCreateInput) {
    return this.prisma.activityLog.create({ data });
  }

  async listar(organizationId: string, q: ActividadQueryDto): Promise<ActividadPage> {
    const filas = await this.prisma.activityLog.findMany({
      where: {
        organizationId,
        ...(q.userId && { userId: q.userId }),
        ...(q.role && { actorRole: q.role }),
        ...((q.from || q.to) && {
          createdAt: {
            ...(q.from && { gte: inicioDelDia(q.from) }),
            ...(q.to && { lt: new Date(inicioDelDia(q.to).getTime() + UN_DIA_MS) }),
          },
        }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      // Una de más para saber si hay otra página.
      take: POR_PAGINA + 1,
      ...(q.cursor && { cursor: { id: q.cursor }, skip: 1 }),
    });
    const items = filas.slice(0, POR_PAGINA);
    return {
      items: items.map((f) => ({
        id: f.id,
        createdAt: f.createdAt.toISOString(),
        userId: f.userId,
        actorName: f.actorName,
        actorRole: f.actorRole,
        action: f.action as Accion,
        entityType: f.entityType,
        entityId: f.entityId,
      })),
      nextCursor: filas.length > POR_PAGINA ? items[items.length - 1].id : null,
    };
  }
}

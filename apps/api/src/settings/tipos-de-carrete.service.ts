import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  TipoDeCarreteCreateSchema,
  TipoDeCarreteUpdateSchema,
  type TipoDeCarreteCreate,
  type TipoDeCarreteUpdate,
} from '@calc3d/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { PrismaService } from '../prisma/prisma.service';

/** Lo único que sale: la forma del contrato `TipoDeCarreteSchema`. */
const SALIDA = { id: true, nombre: true, gramos: true } as const;

/**
 * TIPOS DE CARRETE: cuánto pesa el carrete vacío de cada marca de rollo. Hace
 * falta para pesar un rollo empezado (balanza − carrete = filamento que queda).
 *
 * ⚠️ El cierre de mes COPIA el peso al conteo (`inUseCarretePeso` /
 * `runningCarretePeso`), así que editar el peso de un tipo NO mueve ningún mes
 * ya cerrado. Pero el NOMBRE tiene que seguir existiendo para poder decir de
 * dónde salió ese peso: por eso un tipo usado por un conteo no se borra.
 */
@Injectable()
export class TiposDeCarreteService {
  constructor(private prisma: PrismaService) {}

  list(organizationId: string) {
    return this.prisma.tipoDeCarrete.findMany({
      where: { organizationId },
      orderBy: { nombre: 'asc' },
      select: SALIDA,
    });
  }

  /** Tipo de ESTA organización o 404: uno ajeno no se distingue de uno inexistente. */
  private async mine(organizationId: string, id: string) {
    const tipo = await this.prisma.tipoDeCarrete.findFirst({ where: { id, organizationId } });
    if (!tipo) throw new NotFoundException('No existe ese tipo de carrete');
    return tipo;
  }

  /**
   * «Carrete Bambu» y «carrete bambu» son el mismo carrete en un desplegable:
   * se compara sin distinguir mayúsculas. La base solo frena el idéntico
   * (`@@unique`) y lo haría con un 500; acá sale un 409 que dice qué pasó.
   */
  private async exigirNombreLibre(organizationId: string, nombre: string, exceptoId?: string) {
    const repetido = await this.prisma.tipoDeCarrete.findFirst({
      where: {
        organizationId,
        nombre: { equals: nombre, mode: 'insensitive' },
        ...(exceptoId ? { id: { not: exceptoId } } : {}),
      },
    });
    if (repetido) {
      throw new ConflictException(
        `Ya existe un tipo de carrete llamado «${repetido.nombre}». Edita ese en vez de crear otro igual.`,
      );
    }
  }

  async create(organizationId: string, dto: TipoDeCarreteCreate) {
    await this.exigirNombreLibre(organizationId, dto.nombre);
    return this.prisma.tipoDeCarrete.create({
      data: { organizationId, nombre: dto.nombre, gramos: dto.gramos },
      select: SALIDA,
    });
  }

  async update(organizationId: string, id: string, dto: TipoDeCarreteUpdate) {
    await this.mine(organizationId, id);
    if (dto.nombre !== undefined) await this.exigirNombreLibre(organizationId, dto.nombre, id);
    return this.prisma.tipoDeCarrete.update({
      where: { id },
      data: { nombre: dto.nombre, gramos: dto.gramos },
      select: SALIDA,
    });
  }

  async remove(organizationId: string, id: string) {
    const tipo = await this.mine(organizationId, id);

    // ⚠️ Las DOS casillas, cada una con su consulta: un tipo usado solo en
    // `running` tiene que estar igual de protegido. Mirar una sola deja el otro
    // caso pasando en verde y el agujero abierto.
    const [enUso, porTerminarse] = await Promise.all([
      this.prisma.stockCount.count({ where: { organizationId, inUseCarreteTipoId: id } }),
      this.prisma.stockCount.count({ where: { organizationId, runningCarreteTipoId: id } }),
    ]);
    const usos = enUso + porTerminarse;
    if (usos > 0) {
      // No hay «desactivar» en este modelo: la salida real es renombrarlo.
      throw new ConflictException(
        `«${tipo.nombre}» lo usan ${usos} pesaje(s) de cierres de mes (${enUso} como rollo en uso, ` +
          `${porTerminarse} como rollo por terminarse). No se borra porque esos meses quedarían sin poder ` +
          `explicar de dónde salió el peso del carrete. Si el nombre ya no te sirve, cámbialo desde editar.`,
      );
    }

    await this.prisma.tipoDeCarrete.delete({ where: { id } });
    return { ok: true };
  }
}

@UseGuards(JwtAuthGuard)
@Controller('settings/carretes')
export class TiposDeCarreteController {
  constructor(private readonly service: TiposDeCarreteService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.service.list(user.organizationId);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(TipoDeCarreteCreateSchema)) dto: TipoDeCarreteCreate,
  ) {
    return this.service.create(user.organizationId, dto);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(TipoDeCarreteUpdateSchema)) dto: TipoDeCarreteUpdate,
  ) {
    return this.service.update(user.organizationId, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.service.remove(user.organizationId, id);
  }
}

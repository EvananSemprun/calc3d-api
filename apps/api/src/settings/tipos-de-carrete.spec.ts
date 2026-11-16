import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { TipoDeCarreteCreateSchema, TipoDeCarreteUpdateSchema } from '@calc3d/shared';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { TiposDeCarreteService } from './tipos-de-carrete.service';

/**
 * CRUD de tipos de carrete. La base falsa se comporta como Postgres: un `where`
 * sin `organizationId` devuelve de MÁS, así que quitar el filtro por
 * organización se nota. Cada test de aislamiento va con su hermano alcanzable.
 */

const ORG = 'org-A';
const OTRA = 'org-B';

type Tipo = { id: string; organizationId: string; nombre: string; gramos: number };
type Conteo = {
  organizationId: string;
  inUseCarreteTipoId: string | null;
  runningCarreteTipoId: string | null;
};

function baseFalsa(tipos: Tipo[], conteos: Conteo[] = []) {
  let seq = 0;
  const coincide = (t: Tipo, where: any) => {
    if (where.id !== undefined) {
      if (typeof where.id === 'string' && t.id !== where.id) return false;
      if (where.id?.not !== undefined && t.id === where.id.not) return false;
    }
    if (where.organizationId !== undefined && t.organizationId !== where.organizationId) return false;
    if (where.nombre !== undefined) {
      const n = where.nombre;
      const igual =
        n.mode === 'insensitive' ? t.nombre.toLowerCase() === n.equals.toLowerCase() : t.nombre === n.equals;
      if (!igual) return false;
    }
    return true;
  };
  const salida = (t: Tipo) => ({ id: t.id, nombre: t.nombre, gramos: t.gramos });
  return {
    tipoDeCarrete: {
      findMany: jest.fn(async ({ where }: any) => tipos.filter((t) => coincide(t, where)).map(salida)),
      findFirst: jest.fn(async ({ where }: any) => tipos.find((t) => coincide(t, where)) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const t = { id: `t${++seq}`, ...data };
        tipos.push(t);
        return salida(t);
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const t = tipos.find((x) => x.id === where.id)!;
        if (data.nombre !== undefined) t.nombre = data.nombre;
        if (data.gramos !== undefined) t.gramos = data.gramos;
        return salida(t);
      }),
      delete: jest.fn(async ({ where }: any) => {
        tipos.splice(
          tipos.findIndex((x) => x.id === where.id),
          1,
        );
      }),
    },
    stockCount: {
      count: jest.fn(
        async ({ where }: any) =>
          conteos.filter(
            (c) =>
              (where.organizationId === undefined || c.organizationId === where.organizationId) &&
              (where.inUseCarreteTipoId === undefined || c.inUseCarreteTipoId === where.inUseCarreteTipoId) &&
              (where.runningCarreteTipoId === undefined || c.runningCarreteTipoId === where.runningCarreteTipoId),
          ).length,
      ),
    },
  };
}

const servicio = (b: ReturnType<typeof baseFalsa>) => new TiposDeCarreteService(b as never);
const bambu = (): Tipo => ({ id: 'bambu', organizationId: ORG, nombre: 'Carrete Bambu', gramos: 250 });
const ajeno = (): Tipo => ({ id: 'ajeno', organizationId: OTRA, nombre: 'Carrete Ajeno', gramos: 180 });

describe('Tipos de carrete', () => {
  it('crea un tipo de carrete con su peso en gramos', async () => {
    const b = baseFalsa([]);
    const creado = await servicio(b).create(ORG, { nombre: 'Carrete Bambu', gramos: 250 });
    expect(creado).toEqual({ id: expect.any(String), nombre: 'Carrete Bambu', gramos: 250 });
    expect(b.tipoDeCarrete.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: { organizationId: ORG, nombre: 'Carrete Bambu', gramos: 250 } }),
    );
    expect(await servicio(b).list(ORG)).toEqual([creado]);
  });

  describe('nombre repetido', () => {
    it('no deja crear uno con el mismo nombre, ni cambiando mayúsculas (409)', async () => {
      const b = baseFalsa([bambu()]);
      await expect(servicio(b).create(ORG, { nombre: 'carrete BAMBU', gramos: 100 })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(b.tipoDeCarrete.create).not.toHaveBeenCalled();
    });

    it('hermano: el mismo nombre SÍ se acepta en otra organización', async () => {
      const b = baseFalsa([ajeno()]);
      await expect(servicio(b).create(ORG, { nombre: 'Carrete Ajeno', gramos: 100 })).resolves.toMatchObject({
        nombre: 'Carrete Ajeno',
      });
    });

    it('el PATCH tampoco deja renombrarlo a uno que ya existe (409)', async () => {
      const b = baseFalsa([bambu(), { id: 'otro', organizationId: ORG, nombre: 'Genérico', gramos: 200 }]);
      await expect(servicio(b).update(ORG, 'otro', { nombre: 'CARRETE bambu' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(b.tipoDeCarrete.update).not.toHaveBeenCalled();
    });

    it('hermano: guardarse con su propio nombre (o cambiar solo el peso) NO es repetido', async () => {
      const b = baseFalsa([bambu()]);
      await expect(servicio(b).update(ORG, 'bambu', { nombre: 'Carrete Bambu', gramos: 260 })).resolves.toEqual({
        id: 'bambu',
        nombre: 'Carrete Bambu',
        gramos: 260,
      });
      await expect(servicio(b).update(ORG, 'bambu', { gramos: 270 })).resolves.toMatchObject({ gramos: 270 });
    });
  });

  describe('borrar', () => {
    const conteo = (extra: Partial<Conteo>): Conteo => ({
      organizationId: ORG,
      inUseCarreteTipoId: null,
      runningCarreteTipoId: null,
      ...extra,
    });

    it('no deja borrar un tipo que algún conteo ya usó como rollo EN USO: ese mes quedaría sin poder explicarse', async () => {
      const b = baseFalsa([bambu()], [conteo({ inUseCarreteTipoId: 'bambu' })]);
      await expect(servicio(b).remove(ORG, 'bambu')).rejects.toBeInstanceOf(ConflictException);
      expect(b.tipoDeCarrete.delete).not.toHaveBeenCalled();
    });

    it('tampoco si lo usó solo como rollo POR TERMINARSE (la otra relación)', async () => {
      const b = baseFalsa([bambu()], [conteo({ runningCarreteTipoId: 'bambu' })]);
      await expect(servicio(b).remove(ORG, 'bambu')).rejects.toBeInstanceOf(ConflictException);
      expect(b.tipoDeCarrete.delete).not.toHaveBeenCalled();
    });

    it('el rechazo dice cuántos lo usan y manda a renombrar, no a «desactivar» (no existe)', async () => {
      const b = baseFalsa(
        [bambu()],
        [
          conteo({ inUseCarreteTipoId: 'bambu' }),
          conteo({ inUseCarreteTipoId: 'bambu', runningCarreteTipoId: 'bambu' }),
        ],
      );
      const error = await servicio(b)
        .remove(ORG, 'bambu')
        .catch((e) => e);
      expect(error.message).toContain('3 pesaje(s)');
      expect(error.message).toContain('2 como rollo en uso');
      expect(error.message).toContain('1 como rollo por acabarse');
      expect(error.message.toLowerCase()).toContain('cámbialo');
      expect(error.message.toLowerCase()).not.toContain('desactiv');
    });

    it('hermano: un tipo que ningún conteo usó SÍ se borra (y el de otro tipo no lo frena)', async () => {
      const b = baseFalsa(
        [bambu()],
        [conteo({ inUseCarreteTipoId: 'otro-tipo', runningCarreteTipoId: 'otro-tipo' })],
      );
      await expect(servicio(b).remove(ORG, 'bambu')).resolves.toEqual({ ok: true });
      expect(b.tipoDeCarrete.delete).toHaveBeenCalledWith({ where: { id: 'bambu' } });
    });
  });

  describe('aislamiento por organización (IDOR)', () => {
    it('un tipo de otra organización no se ve ni se puede editar ni borrar (404, sin escribir)', async () => {
      const b = baseFalsa([ajeno()]);
      expect(await servicio(b).list(ORG)).toEqual([]);
      await expect(servicio(b).update(ORG, 'ajeno', { gramos: 1 })).rejects.toBeInstanceOf(NotFoundException);
      await expect(servicio(b).remove(ORG, 'ajeno')).rejects.toBeInstanceOf(NotFoundException);
      expect(b.tipoDeCarrete.update).not.toHaveBeenCalled();
      expect(b.tipoDeCarrete.delete).not.toHaveBeenCalled();
    });

    it('el mismo tipo SÍ se alcanza desde su propia organización', async () => {
      const b = baseFalsa([ajeno()]);
      expect(await servicio(b).list(OTRA)).toEqual([{ id: 'ajeno', nombre: 'Carrete Ajeno', gramos: 180 }]);
      await expect(servicio(b).update(OTRA, 'ajeno', { gramos: 190 })).resolves.toMatchObject({ gramos: 190 });
      await expect(servicio(b).remove(OTRA, 'ajeno')).resolves.toEqual({ ok: true });
    });

    it('los conteos de otra organización no frenan el borrado de este tipo', async () => {
      const b = baseFalsa(
        [bambu()],
        [{ organizationId: OTRA, inUseCarreteTipoId: 'bambu', runningCarreteTipoId: 'bambu' }],
      );
      await expect(servicio(b).remove(ORG, 'bambu')).resolves.toEqual({ ok: true });
    });
  });

  describe('lo que entra (pipe real)', () => {
    const alta = new ZodValidationPipe(TipoDeCarreteCreateSchema);
    const edicion = new ZodValidationPipe(TipoDeCarreteUpdateSchema);

    it('rechaza nombre vacío y peso negativo o con decimales', () => {
      expect(() => alta.transform({ nombre: '  ', gramos: 250 })).toThrow(BadRequestException);
      expect(() => alta.transform({ nombre: 'X', gramos: -1 })).toThrow(BadRequestException);
      expect(() => alta.transform({ nombre: 'X', gramos: 250.5 })).toThrow(BadRequestException);
    });

    it('pone tope al nombre: 80 letras', () => {
      expect(() => alta.transform({ nombre: 'x'.repeat(81), gramos: 250 })).toThrow(BadRequestException);
      expect(() => edicion.transform({ nombre: 'x'.repeat(81) })).toThrow(BadRequestException);
      expect(alta.transform({ nombre: 'x'.repeat(80), gramos: 250 })).toBeTruthy();
    });

    it('pone tope al peso: el mismo techo que la balanza (1.000.000 g)', () => {
      expect(() => alta.transform({ nombre: 'X', gramos: 1_000_001 })).toThrow(BadRequestException);
      expect(() => edicion.transform({ gramos: 1_000_001 })).toThrow(BadRequestException);
      expect(alta.transform({ nombre: 'X', gramos: 1_000_000 })).toBeTruthy();
    });

    it('el alta descarta un id que venga en el cuerpo; la edición acepta cambiar solo el peso', () => {
      expect(alta.transform({ id: 'robado', nombre: 'X', gramos: 250 })).toEqual({ nombre: 'X', gramos: 250 });
      expect(edicion.transform({ gramos: 300 })).toEqual({ gramos: 300 });
    });
  });
});

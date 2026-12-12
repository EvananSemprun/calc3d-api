import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import {
  UpdateMeSchema,
  UserCreateSchema,
  UserPasswordSchema,
  UserRoleUpdateSchema,
  type UpdateMeDto,
  type UserCreateDto,
  type UserPasswordDto,
  type UserRoleUpdateDto,
} from '@calc3d/shared';
import * as bcrypt from 'bcryptjs';
import { Entidad, Permiso, SinToken, SoloDueno } from '../permisos/decoradores';
import { CurrentUser, type AuthUser } from '../common/auth-user';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { AuthModule } from '../auth/auth.module';
import { PrismaService } from '../prisma/prisma.service';
import { UsuariosService } from './usuarios.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Datos del usuario autenticado. */
  async me(actor: AuthUser) {
    return {
      id: actor.userId,
      email: actor.email,
      name: actor.name,
      role: actor.role,
      organizationId: actor.organizationId,
    };
  }

  /** Editar mi propio perfil (nombre, correo, contraseña). */
  async updateMe(actor: AuthUser, dto: UpdateMeDto) {
    await this.ensureEmailFree(dto.email, actor.userId);
    const data = await this.buildUserData(dto);
    const user = await this.prisma.user.update({
      where: { id: actor.userId },
      data,
      select: { id: true, email: true, name: true },
    });
    return { ...user, role: actor.role };
  }

  // --- Helpers ---

  private async ensureEmailFree(email: string | undefined, exceptUserId?: string) {
    if (!email) return;
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing && existing.id !== exceptUserId) {
      throw new ConflictException('Ya existe una cuenta con ese correo');
    }
  }

  private async buildUserData(dto: { name?: string; email?: string; password?: string }) {
    const data: { name?: string; email?: string; passwordHash?: string } = {};
    if (dto.name !== undefined) data.name = dto.name;
    if (dto.email !== undefined) data.email = dto.email;
    if (dto.password) data.passwordHash = await bcrypt.hash(dto.password, 10);
    return data;
  }
}

@Controller('users')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  @SinToken()
  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.service.me(user);
  }

  @Permiso('profile.update')
  @Patch('me')
  updateMe(@CurrentUser() user: AuthUser, @Body(new ZodValidationPipe(UpdateMeSchema)) dto: UpdateMeDto) {
    return this.service.updateMe(user, dto);
  }
}

@Entidad('user')
@SoloDueno()
@Controller('users')
export class UsuariosController {
  constructor(private readonly service: UsuariosService) {}

  @Get()
  listar(@CurrentUser() actor: AuthUser) {
    return this.service.listar(actor);
  }

  @Permiso('users.manage')
  @Post()
  crear(@CurrentUser() actor: AuthUser, @Body(new ZodValidationPipe(UserCreateSchema)) dto: UserCreateDto) {
    return this.service.crear(actor, dto);
  }

  @Permiso('users.manage')
  @Patch(':id/role')
  cambiarRol(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UserRoleUpdateSchema)) dto: UserRoleUpdateDto,
  ) {
    return this.service.cambiarRol(actor, id, dto.role);
  }

  @Permiso('users.manage')
  @Post(':id/disable')
  @HttpCode(HttpStatus.OK)
  desactivar(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    return this.service.desactivar(actor, id);
  }

  @Permiso('users.manage')
  @Post(':id/enable')
  @HttpCode(HttpStatus.OK)
  reactivar(@CurrentUser() actor: AuthUser, @Param('id') id: string) {
    return this.service.reactivar(actor, id);
  }

  @Permiso('users.manage')
  @Post(':id/password')
  @HttpCode(HttpStatus.OK)
  ponerPassword(
    @CurrentUser() actor: AuthUser,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(UserPasswordSchema)) dto: UserPasswordDto,
  ) {
    return this.service.ponerPassword(actor, id, dto.password);
  }
}

@Module({
  imports: [AuthModule],
  controllers: [UsersController, UsuariosController],
  providers: [UsersService, UsuariosService],
})
export class UsersModule {}

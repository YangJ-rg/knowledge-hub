import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { CreateMemoryDto } from './dto/create-memory.dto';
import { QueryMemoryDto } from './dto/query-memory.dto';
import { MemoryService } from './memory.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { resolveRequestUserId } from '../common/security/request-user';

@Controller('memories')
export class MemoryController {
  constructor(private readonly memoryService: MemoryService) {}

  @Get()
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_READ)
  list(
    @Query() query: QueryMemoryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.memoryService.list({
      ...query,
      userId: resolveRequestUserId(user, query.userId, {
        required: Boolean(user),
      }),
    });
  }

  @Post()
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_WRITE)
  create(
    @Body() dto: CreateMemoryDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.memoryService.createManual({
      ...dto,
      userId: resolveRequestUserId(user, dto.userId, {
        required: Boolean(user),
      }),
    });
  }

  @Delete(':id')
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_DELETE)
  remove(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.memoryService.remove(
      id,
      resolveRequestUserId(user, userId, { required: Boolean(user) }),
    );
  }
}

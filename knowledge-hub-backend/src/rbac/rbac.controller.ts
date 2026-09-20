import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { AuthorizationService } from './authorization.service';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from './rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { resolveRequestUserId } from '../common/security/request-user';
import { AssignRoleDto } from './dto/assign-role.dto';
import { CreateRoleDto } from './dto/create-role.dto';
import { DocumentAclDto } from './dto/document-acl.dto';
import { UpdateStatusDto } from './dto/update-status.dto';
import { UpdateRolePermissionsDto } from './dto/update-role-permissions.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { ModelConfigService } from './model-config.service';
import { ModelConfigDto } from './dto/model-config.dto';

@Controller('rbac')
export class RbacController {
  constructor(
    private readonly authorization: AuthorizationService,
    private readonly modelConfig: ModelConfigService,
  ) {}

  @Get('model-config')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  listModelConfigs() {
    return this.modelConfig.list();
  }

  @Put('model-config/:purpose')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_PERMISSION_MANAGE)
  saveModelConfig(
    @Param('purpose') purpose: string,
    @Body() body: ModelConfigDto,
  ) {
    return this.modelConfig.save(
      purpose as Parameters<ModelConfigService['save']>[0],
      body,
    );
  }

  @Get('me')
  currentAccess(@CurrentUser() user?: AuthenticatedUser) {
    return this.authorization.getCurrentAccess(
      resolveRequestUserId(user, undefined, { required: true })!,
    );
  }

  @Get('roles')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  listRoles(
    @Query('operatorId') operatorId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listRoles(
      resolveRequestUserId(user, operatorId, { required: true }),
    );
  }

  @Get('permissions')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  listPermissions(
    @Query('operatorId') operatorId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listPermissions(
      resolveRequestUserId(user, operatorId, { required: true }),
    );
  }

  @Get('users')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_USER_ROLE_MANAGE)
  listUsers(
    @Query('operatorId') operatorId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listUsers(
      resolveRequestUserId(user, operatorId, { required: true }),
    );
  }

  @Post('roles')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  createRole(
    @Body() body: CreateRoleDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.createRole(
      resolveRequestUserId(user, undefined, { required: true })!,
      body,
    );
  }

  @Patch('roles/:roleCode')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  updateRole(
    @Param('roleCode') roleCode: string,
    @Body() body: UpdateRoleDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.updateRole(
      resolveRequestUserId(user, undefined, { required: true })!,
      roleCode,
      body,
    );
  }

  @Delete('roles/:roleCode')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  deleteRole(
    @Param('roleCode') roleCode: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.deleteRole(
      resolveRequestUserId(user, undefined, { required: true })!,
      roleCode,
    );
  }

  @Get('roles/:roleCode/permissions')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  listRolePermissions(
    @Param('roleCode') roleCode: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listRolePermissions(
      resolveRequestUserId(user, undefined, { required: true })!,
      roleCode,
    );
  }

  @Put('roles/:roleCode/permissions')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  setRolePermissions(
    @Param('roleCode') roleCode: string,
    @Body() body: UpdateRolePermissionsDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.setRolePermissions(
      resolveRequestUserId(user, undefined, { required: true })!,
      roleCode,
      body.permissionCodes,
    );
  }

  @Get('audit-logs')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  listAuditLogs(
    @Query('operatorId') operatorId?: string,
    @Query('limit') limit?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listAuditLogs(
      resolveRequestUserId(user, operatorId, { required: true }),
      Number(limit ?? 100),
    );
  }

  @Patch('roles/:roleCode/status')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  setRoleEnabled(
    @Param('roleCode') roleCode: string,
    @Body() body: UpdateStatusDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.setRoleEnabled(
      resolveRequestUserId(user, undefined, { required: true })!,
      roleCode,
      body.enabled,
    );
  }

  @Patch('permissions/:permissionCode/status')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_ROLE_MANAGE)
  setPermissionEnabled(
    @Param('permissionCode') permissionCode: string,
    @Body() body: UpdateStatusDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.setPermissionEnabled(
      resolveRequestUserId(user, undefined, { required: true })!,
      permissionCode,
      body.enabled,
    );
  }

  @Post('users/:userId/roles')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_USER_ROLE_MANAGE)
  assignRole(
    @Param('userId') userId: string,
    @Body() body: AssignRoleDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.assignRole(
      resolveRequestUserId(user, undefined, { required: true })!,
      userId,
      body.roleCode,
      body.scopeType,
      body.scopeId,
      body.expiresAt ? new Date(body.expiresAt) : null,
    );
  }

  @Delete('users/:userId/roles/:roleCode')
  @RequirePermission(RBAC_PERMISSIONS.SYSTEM_USER_ROLE_MANAGE)
  revokeRole(
    @Param('userId') userId: string,
    @Param('roleCode') roleCode: string,
    @Query('scopeType') scopeType: string | undefined,
    @Query('scopeId') scopeId: string | undefined,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.revokeRole(
      resolveRequestUserId(user, undefined, { required: true })!,
      userId,
      roleCode,
      scopeType,
      scopeId,
    );
  }

  @Get('documents/:documentId/acl')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_ACL)
  listDocumentAcl(
    @Param('documentId') documentId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.listDocumentAcl(
      resolveRequestUserId(user, undefined, { required: true })!,
      documentId,
    );
  }

  @Post('documents/:documentId/acl')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_ACL)
  upsertDocumentAcl(
    @Param('documentId') documentId: string,
    @Body() body: DocumentAclDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.upsertDocumentAcl(
      resolveRequestUserId(user, undefined, { required: true })!,
      documentId,
      {
        ...body,
        expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
      },
    );
  }

  @Delete('documents/acl/:aclId')
  @RequirePermission(RBAC_PERMISSIONS.DOCUMENT_ACL)
  removeDocumentAcl(
    @Param('aclId') aclId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.authorization.removeDocumentAcl(
      resolveRequestUserId(user, undefined, { required: true })!,
      aclId,
    );
  }
}

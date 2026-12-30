import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { DocumentPipelinePublisher } from '../mq/document-pipeline.publisher';
import {
  DocumentEntity,
  DocumentStatus,
} from '../document/entities/document.entity';
import {
  RBAC_PERMISSIONS,
  RbacAction,
  RbacRoleGrant,
  RbacUserContext,
  RetrievalPermissionContext,
} from './rbac.types';
import { RbacAuditLogEntity } from './entities/rbac-audit-log.entity';

interface RbacRow {
  role_id?: string;
  role_code?: string;
  permission_code?: string;
  scope_type?: string;
  scope_id?: string | null;
  expires_at?: Date | null;
}

/**
 * 统一 RBAC 授权服务。
 *
 * 所有资源访问都以 RBAC 为准。当前产品策略为：数据库中状态正常的注册用户
 * 自动获得全部已启用权限和全局资源访问能力；匿名、停用、不存在的用户以及
 * RBAC 数据源不可用的请求仍然 Fail-Closed。
 */
@Injectable()
export class AuthorizationService {
  private readonly logger = new Logger(AuthorizationService.name);
  private readonly cache = new Map<
    string,
    { expiresAt: number; context: RbacUserContext }
  >();
  private readonly cacheTtlMs = 60_000;

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    @Optional() private readonly pipelinePublisher?: DocumentPipelinePublisher,
  ) {}

  async resolveUserContext(
    userId?: string | null,
    teamIds: string[] = [],
    fresh = false,
  ): Promise<RbacUserContext> {
    const normalizedUserId = this.normalize(userId);
    const normalizedTeams = [
      ...new Set(teamIds.map((id) => this.normalize(id)).filter(Boolean)),
    ];
    const cacheKey = `${normalizedUserId ?? 'anonymous'}:${normalizedTeams.join(',')}`;
    // 回看历史证据需重新核实授权，不能依赖撤权前缓存的角色和权限。
    const cached = fresh ? undefined : this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.context;

    const emptyContext: RbacUserContext = {
      userId: normalizedUserId,
      roleCodes: [],
      permissionCodes: [],
      teamIds: normalizedTeams,
      roleIds: [],
      roleGrants: [],
      isSystemAdmin: false,
      permissionVersion: 1,
    };

    const context = { ...emptyContext };
    if (normalizedUserId) {
      try {
        const activeUsers = await this.em.query(
          `SELECT id FROM kh_user WHERE id = $1 AND status = 'active' LIMIT 1`,
          [normalizedUserId],
        );
        if (!activeUsers[0]) {
          const result = { ...context, teamIds: normalizedTeams };
          this.cache.set(cacheKey, {
            expiresAt: Date.now() + this.cacheTtlMs,
            context: result,
          });
          return result;
        }

        const rows = await this.em.query(
          `
          SELECT r.id AS role_id,
                 r.code AS role_code,
                 p.code AS permission_code,
                 ur.scope_type,
                 ur.scope_id,
                 ur.expires_at
          FROM kh_user_role ur
          JOIN kh_role r ON r.id = ur.role_id AND r.enabled = true
          LEFT JOIN kh_role_permission rp ON rp.role_id = r.id
          LEFT JOIN kh_permission p ON p.id = rp.permission_id AND p.enabled = true
          WHERE ur.user_id = $1
            AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
          `,
          [normalizedUserId],
        );
        context.roleCodes = [
          ...new Set(rows.map((row) => row.role_code).filter(Boolean)),
        ] as string[];
        context.roleIds = [
          ...new Set(rows.map((row) => row.role_id).filter(Boolean)),
        ] as string[];
        context.permissionCodes = [
          ...new Set(rows.map((row) => row.permission_code).filter(Boolean)),
        ] as string[];
        context.roleGrants = rows
          .filter((row) => row.role_id && row.role_code)
          .map((row) => ({
            roleId: row.role_id as string,
            roleCode: row.role_code as string,
            scopeType: (row.scope_type ||
              'global') as RbacRoleGrant['scopeType'],
            scopeId: row.scope_id ?? null,
            expiresAt: row.expires_at?.toISOString?.() ?? null,
            permissionCode: row.permission_code ?? null,
          }));
        context.isSystemAdmin = rows.some(
          (row) =>
            row.role_code === 'platform_admin' &&
            (row.scope_type ?? 'global') === 'global',
        );
      } catch (error) {
        // RBAC 数据源不可用时保持空权限，由调用方统一 Fail-Closed。
        this.logger.warn(
          `RBAC 上下文读取失败，已拒绝本次权限校验：${error instanceof Error ? error.message : String(error)}`,
        );
        return emptyContext;
      }
    }

    const result = { ...context, teamIds: normalizedTeams };
    this.cache.set(cacheKey, {
      expiresAt: Date.now() + this.cacheTtlMs,
      context: result,
    });
    return result;
  }

  async resolveRetrievalContext(
    userId?: string | null,
    teamIds: string[] = [],
    fresh = false,
  ): Promise<RetrievalPermissionContext> {
    const context = await this.resolveUserContext(userId, teamIds, fresh);
    const effectiveRoleCodes = context.isSystemAdmin
      ? context.roleCodes
      : context.roleGrants.length
        ? [
            ...new Set(
              context.roleGrants
                .filter(
                  (grant) =>
                    grant.scopeType === 'global' ||
                    (grant.scopeType === 'team' &&
                      grant.scopeId &&
                      context.teamIds.includes(grant.scopeId)),
                )
                .map((grant) => grant.roleCode),
            ),
          ]
        : context.roleCodes;
    const effectivePermissionCodes = context.isSystemAdmin
      ? context.permissionCodes
      : context.roleGrants.length
        ? [
            ...new Set(
              context.roleGrants
                .filter(
                  (grant) =>
                    grant.scopeType === 'global' ||
                    (grant.scopeType === 'team' &&
                      grant.scopeId &&
                      context.teamIds.includes(grant.scopeId)),
                )
                .map((grant) => grant.permissionCode)
                .filter((code): code is string => Boolean(code)),
            ),
          ]
        : context.permissionCodes;
    return {
      ...context,
      roleCodes: effectiveRoleCodes,
      permissionCodes: effectivePermissionCodes,
      isSystemAdmin: context.isSystemAdmin,
      allowedRoleCodes: effectiveRoleCodes,
      allowedTeamIds: context.teamIds,
    };
  }

  /** Index and cache ACLs are recall hints. Only PostgreSQL can authorize evidence. */
  async readableDocumentIds(
    documentIds: readonly string[],
    user?: { userId?: string | null; teamIds?: string[] },
    action: 'search' | 'read' = 'search',
  ): Promise<Set<string>> {
    const ids = [...new Set(documentIds.filter((id) =>
      typeof id === 'string' && /^[0-9]{1,19}$/.test(id) &&
      BigInt(id) <= 9223372036854775807n,
    ))];
    if (!ids.length || !user?.userId) return new Set();
    try {
      const context = await this.resolveRetrievalContext(
        user.userId, user.teamIds ?? [], true,
      );
      const docs = await this.em.find(DocumentEntity, {
        where: { id: In(ids), deleted: false },
        select: {
          id: true, status: true, isPublic: true, createBy: true, authorId: true,
          teamId: true, visibility: true, allowedRoleCodes: true,
          allowedUserIds: true, allowedTeamIds: true,
        },
      });
      return new Set(docs.filter((doc) =>
        this.canAccessDocument(doc, action, context),
      ).map((doc) => doc.id));
    } catch {
      this.logger.warn('无法核验当前文档权限，已舍弃检索证据');
      return new Set();
    }
  }

  async filterReadableDocumentEvidence<T extends { documentId: string }>(
    evidence: readonly T[],
    user?: { userId?: string | null; teamIds?: string[] },
    action: 'search' | 'read' = 'search',
  ): Promise<T[]> {
    const allowed = await this.readableDocumentIds(
      evidence.map(({ documentId }) => documentId), user, action,
    );
    return evidence.filter(({ documentId }) => allowed.has(documentId));
  }

  invalidateUser(userId?: string | null) {
    const prefix = `${this.normalize(userId) ?? 'anonymous'}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  private invalidateAll() {
    this.cache.clear();
  }

  hasPermission(context: RbacUserContext, permission: string) {
    if (context.isSystemAdmin || context.permissionCodes.includes(permission))
      return true;
    // 权限字典已切换为模块级权限；旧控制器权限码统一映射到所属模块，保证接口平滑过渡。
    const modulePermission: Record<string, string> = {
      'document:read': 'document:module_view',
      'document:search': 'search:module_view',
      'graph:read': 'graph:node_view',
      'chat:read': 'chat:module_view',
      'chat:write': 'chat:module_use',
      'memory:read': 'memory:module_view',
      'memory:write': 'memory:module_view',
      'memory:delete': 'memory:module_view',
      'evaluation:read': 'evaluation:module_view',
      'evaluation:write': 'evaluation:module_view',
      'evaluation:run': 'evaluation:module_view',
      'evaluation:review': 'evaluation:module_view',
      'code:read': 'document:module_view',
      'code:manage': 'document:module_view',
    };
    const mapped = modulePermission[permission];
    return Boolean(mapped && context.permissionCodes.includes(mapped));
  }

  permissionForAction(action: RbacAction) {
    const mapping: Record<RbacAction, string> = {
      read: RBAC_PERMISSIONS.DOCUMENT_READ,
      search: RBAC_PERMISSIONS.DOCUMENT_SEARCH,
      create: RBAC_PERMISSIONS.DOCUMENT_CREATE,
      update: RBAC_PERMISSIONS.DOCUMENT_UPDATE,
      delete: RBAC_PERMISSIONS.DOCUMENT_DELETE,
      review: RBAC_PERMISSIONS.DOCUMENT_REVIEW,
      publish: RBAC_PERMISSIONS.DOCUMENT_PUBLISH,
      unpublish: RBAC_PERMISSIONS.DOCUMENT_UNPUBLISH,
      manage_acl: RBAC_PERMISSIONS.DOCUMENT_ACL,
      rebuild: RBAC_PERMISSIONS.INDEX_REBUILD,
    };
    return mapping[action];
  }

  /**
   * 判断文档级权限。文档公开性、作者、团队和 ACL 只作为资源范围条件，
   * 不能替代 RBAC 动作权限。
   */
  canAccessDocument(
    doc: Pick<
      DocumentEntity,
      | 'id'
      | 'status'
      | 'isPublic'
      | 'createBy'
      | 'authorId'
      | 'teamId'
      | 'visibility'
      | 'allowedRoleCodes'
      | 'allowedUserIds'
      | 'allowedTeamIds'
    >,
    action: RbacAction,
    context: RbacUserContext,
  ) {
    const required = this.permissionForAction(action);
    const isPublished = doc.status === DocumentStatus.Published;

    if (action === 'read' || action === 'search') {
      if (!isPublished) return false;
      if (
        !this.hasPermission(context, required) &&
        !this.hasPermission(context, RBAC_PERMISSIONS.DOCUMENT_READ_ALL)
      ) {
        return false;
      }
      if (context.isSystemAdmin) return true;
      if (doc.isPublic || doc.visibility === 'public') return true;
      if (
        context.userId &&
        (doc.createBy === context.userId || doc.authorId === context.userId)
      ) {
        return true;
      }
      if (context.userId && doc.allowedUserIds?.includes(context.userId)) {
        return true;
      }
      if (doc.teamId && context.teamIds.includes(doc.teamId)) {
        return true;
      }
      if (doc.allowedTeamIds?.some((id) => context.teamIds.includes(id))) {
        return true;
      }
      return Boolean(
        doc.allowedRoleCodes?.some((code) => context.roleCodes.includes(code)),
      );
    }

    if (context.isSystemAdmin) return true;
    if (!this.hasPermission(context, required) || !context.userId) return false;
    if (doc.createBy === context.userId || doc.authorId === context.userId) {
      return true;
    }
    return context.roleGrants.some(
      (grant) =>
        grant.permissionCode === required &&
        ((grant.scopeType === 'document' && grant.scopeId === doc.id) ||
          (grant.scopeType === 'team' &&
            Boolean(doc.teamId) &&
            grant.scopeId === doc.teamId)),
    );
  }

  async listRoles(operatorId?: string | null) {
    await this.assertAdmin(operatorId);
    return this.em.query(
      `SELECT id, code, name, description, enabled, is_system AS "isSystem", created_at AS "createdAt"
       FROM kh_role ORDER BY is_system DESC, code ASC`,
    );
  }

  /** 返回当前登录用户的有效权限，用于前端导航和模块可见性控制。 */
  async getCurrentAccess(userId: string) {
    const context = await this.resolveUserContext(userId);
    return {
      userId: context.userId,
      roleCodes: context.roleCodes,
      permissionCodes: context.permissionCodes,
      isSystemAdmin: context.isSystemAdmin,
    };
  }

  async listPermissions(operatorId?: string | null) {
    await this.assertAdmin(operatorId);
    return this.em.query(
      `SELECT id, code, name, resource, action, description, enabled
       FROM kh_permission ORDER BY resource ASC, action ASC, code ASC`,
    );
  }

  /** 查询用户及其当前有效角色，供系统管理员配置用户权限。 */
  async listUsers(operatorId?: string | null) {
    await this.assertAdmin(operatorId, 'system:user_role_manage');
    return this.em.query(
      `SELECT u.id, u.username, u.display_name AS "displayName", u.email, u.status,
              u.created_at AS "createdAt",
              COALESCE(
                json_agg(
                  json_build_object(
                    'code', r.code,
                    'name', r.name,
                    'scopeType', ur.scope_type,
                    'scopeId', ur.scope_id,
                    'expiresAt', ur.expires_at
                  ) ORDER BY r.code
                ) FILTER (WHERE r.id IS NOT NULL),
                '[]'::json
              ) AS roles
       FROM kh_user u
       LEFT JOIN kh_user_role ur
         ON ur.user_id = u.id
        AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
       LEFT JOIN kh_role r ON r.id = ur.role_id AND r.enabled = true
       GROUP BY u.id
       ORDER BY u.created_at DESC, u.username ASC`,
    );
  }

  /** 创建自定义角色；系统内置角色保持只读，避免破坏基础权限模型。 */
  async createRole(
    operatorId: string,
    input: { code: string; name: string; description?: string | null },
  ) {
    await this.assertAdmin(operatorId, 'system:role_manage');
    const code = input.code.trim();
    const name = input.name.trim();
    const description = input.description?.trim() || null;
    if (!/^[a-z][a-z0-9_-]*$/.test(code)) {
      throw new BadRequestException('角色编码格式无效');
    }
    if (!name) throw new BadRequestException('角色名称不能为空');
    const rows = await this.em.query(
      `INSERT INTO kh_role(id, code, name, description, enabled, is_system)
       VALUES ($1, $2, $3, $4, true, false)
       RETURNING id, code, name, description, enabled, is_system AS "isSystem", created_at AS "createdAt"`,
      [randomUUID(), code, name, description],
    );
    if (!rows[0]) throw new BadRequestException('角色创建失败');
    await this.writeAudit(operatorId, 'create_role', 'role', code, null, {
      name,
      description,
    });
    this.invalidateAll();
    return rows[0];
  }

  /** 修改自定义角色的展示名称和说明；角色编码保持稳定，避免影响既有授权引用。 */
  async updateRole(
    operatorId: string,
    roleCode: string,
    input: { name: string; description?: string | null },
  ) {
    await this.assertAdmin(operatorId, 'system:role_manage');
    const normalizedCode = roleCode.trim();
    const name = input.name.trim();
    const description = input.description?.trim() || null;
    if (!name) throw new BadRequestException('角色名称不能为空');
    const currentRows = await this.em.query(
      `SELECT code, name, description, is_system AS "isSystem"
       FROM kh_role WHERE code = $1`,
      [normalizedCode],
    );
    const current = currentRows[0];
    if (!current) throw new BadRequestException('角色不存在');
    if (current.isSystem) {
      throw new BadRequestException('系统内置角色不支持修改');
    }
    const rows = await this.em.query(
      `UPDATE kh_role
       SET name = $1, description = $2, updated_at = NOW()
       WHERE code = $3 AND is_system = false
       RETURNING id, code, name, description, enabled, is_system AS "isSystem", created_at AS "createdAt"`,
      [name, description, normalizedCode],
    );
    if (!rows[0]) throw new BadRequestException('角色更新失败');
    await this.writeAudit(
      operatorId,
      'update_role',
      'role',
      normalizedCode,
      { name: current.name, description: current.description },
      { name, description },
    );
    this.invalidateAll();
    return rows[0];
  }

  /** 删除自定义角色；存在用户分配或文档 ACL 引用时拒绝删除，避免权限意外丢失。 */
  async deleteRole(operatorId: string, roleCode: string) {
    await this.assertAdmin(operatorId, 'system:role_manage');
    const normalizedCode = roleCode.trim();
    const roleRows = await this.em.query(
      `SELECT id, code, name, description, is_system AS "isSystem"
       FROM kh_role WHERE code = $1`,
      [normalizedCode],
    );
    const role = roleRows[0];
    if (!role) throw new BadRequestException('角色不存在');
    if (role.isSystem) {
      throw new BadRequestException('系统内置角色不支持删除');
    }
    const assignmentRows = await this.em.query(
      `SELECT COUNT(*)::int AS count FROM kh_user_role WHERE role_id = $1`,
      [role.id],
    );
    const aclRows = await this.em.query(
      `SELECT COUNT(*)::int AS count
       FROM kh_document_acl
       WHERE role_id = $1 AND enabled = true`,
      [role.id],
    );
    const assignmentCount = Number(assignmentRows[0]?.count ?? 0);
    const aclCount = Number(aclRows[0]?.count ?? 0);
    if (assignmentCount || aclCount) {
      throw new BadRequestException(
        `角色仍被使用，暂不能删除（${assignmentCount} 个用户分配，${aclCount} 条文档授权）`,
      );
    }
    await this.em.query(`DELETE FROM kh_role WHERE id = $1`, [role.id]);
    await this.writeAudit(
      operatorId,
      'delete_role',
      'role',
      normalizedCode,
      { name: role.name, description: role.description },
      null,
    );
    this.invalidateAll();
    return { code: normalizedCode, deleted: true };
  }

  /** 查询指定角色已绑定的功能权限编码。 */
  async listRolePermissions(operatorId: string, roleCode: string) {
    await this.assertAdmin(operatorId, 'system:role_manage');
    return this.em.query(
      `SELECT p.id, p.code, p.name, p.resource, p.action, p.description, p.enabled
       FROM kh_role r
       JOIN kh_role_permission rp ON rp.role_id = r.id
       JOIN kh_permission p ON p.id = rp.permission_id
       WHERE r.code = $1
       ORDER BY p.resource ASC, p.action ASC, p.code ASC`,
      [roleCode],
    );
  }

  /** 覆盖自定义角色的功能权限集合。 */
  async setRolePermissions(
    operatorId: string,
    roleCode: string,
    permissionCodes: string[],
  ) {
    await this.assertAdmin(operatorId, 'system:role_manage');
    const normalizedCode = roleCode.trim();
    const roleRows = await this.em.query(
      `SELECT id, code, is_system AS "isSystem" FROM kh_role WHERE code = $1`,
      [normalizedCode],
    );
    const role = roleRows[0];
    if (!role) throw new BadRequestException('角色不存在');
    if (role.isSystem) {
      throw new BadRequestException('系统内置角色不支持修改权限');
    }

    const codes = [
      ...new Set(
        (Array.isArray(permissionCodes) ? permissionCodes : [])
          .map((code) => String(code).trim())
          .filter(Boolean),
      ),
    ];
    const permissions = codes.length
      ? await this.em.query(
          `SELECT id, code FROM kh_permission WHERE code = ANY($1::varchar[]) AND enabled = true`,
          [codes],
        )
      : [];
    if (permissions.length !== codes.length) {
      throw new BadRequestException('包含不存在或已禁用的功能权限');
    }

    await this.em.transaction(async (manager) => {
      await manager.query(`DELETE FROM kh_role_permission WHERE role_id = $1`, [
        role.id,
      ]);
      for (const permission of permissions) {
        await manager.query(
          `INSERT INTO kh_role_permission(role_id, permission_id) VALUES ($1, $2)`,
          [role.id, permission.id],
        );
      }
    });
    await this.writeAudit(
      operatorId,
      'set_role_permissions',
      'role',
      normalizedCode,
      null,
      { permissionCodes: codes },
    );
    this.invalidateAll();
    return { roleCode: normalizedCode, permissionCodes: codes };
  }

  async listAuditLogs(operatorId?: string | null, limit = 100) {
    await this.assertAdmin(operatorId);
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    return this.em.query(
      `SELECT id, operator_id AS "operatorId", action, target_type AS "targetType",
              target_id AS "targetId", before_data AS "beforeData", after_data AS "afterData",
              request_id AS "requestId", ip_address AS "ipAddress", created_at AS "createdAt"
       FROM kh_rbac_audit_log ORDER BY created_at DESC LIMIT $1`,
      [safeLimit],
    );
  }

  async setRoleEnabled(operatorId: string, roleCode: string, enabled: boolean) {
    await this.assertAdmin(operatorId);
    const rows = await this.em.query(
      `UPDATE kh_role SET enabled = $1, updated_at = NOW() WHERE code = $2 AND is_system = false RETURNING code, enabled`,
      [enabled, roleCode],
    );
    if (!rows[0]) throw new BadRequestException('角色不存在或系统角色不可禁用');
    this.invalidateAll();
    await this.writeAudit(
      operatorId,
      'set_role_enabled',
      'role',
      roleCode,
      null,
      { enabled },
    );
    return rows[0];
  }

  async setPermissionEnabled(
    operatorId: string,
    permissionCode: string,
    enabled: boolean,
  ) {
    await this.assertAdmin(operatorId);
    const rows = await this.em.query(
      `UPDATE kh_permission SET enabled = $1 WHERE code = $2 RETURNING code, enabled`,
      [enabled, permissionCode],
    );
    if (!rows[0]) throw new BadRequestException('权限不存在');
    this.invalidateAll();
    await this.writeAudit(
      operatorId,
      'set_permission_enabled',
      'permission',
      permissionCode,
      null,
      { enabled },
    );
    return rows[0];
  }

  async assignRole(
    operatorId: string,
    userId: string,
    roleCode: string,
    scopeType = 'global',
    scopeId?: string | null,
    expiresAt?: Date | null,
  ) {
    const operator = await this.assertAdmin(
      operatorId,
      'system:user_role_manage',
    );
    const normalizedScope = scopeType || 'global';
    if (
      !['global', 'team', 'knowledge_base', 'document'].includes(
        normalizedScope,
      )
    ) {
      throw new BadRequestException('无效的角色作用域');
    }
    if (normalizedScope === 'global' && scopeId) {
      throw new BadRequestException('global 角色不能携带 scopeId');
    }
    if (normalizedScope !== 'global' && !scopeId?.trim()) {
      throw new BadRequestException('非 global 角色必须携带 scopeId');
    }
    const role = await this.em.query(
      `SELECT id FROM kh_role WHERE code = $1 AND enabled = true`,
      [roleCode],
    );
    if (!role[0])
      throw new BadRequestException(`角色不存在或已禁用：${roleCode}`);
    if (
      ['default_user', 'platform_admin'].includes(roleCode) &&
      !operator.isSystemAdmin
    ) {
      throw new ForbiddenException('只有平台管理员可以分配系统内置角色');
    }
    if (roleCode === 'platform_admin' && normalizedScope !== 'global') {
      throw new BadRequestException('平台管理员角色只能使用 global 作用域');
    }
    const normalizedScopeId = scopeId?.trim() ?? null;
    await this.em.transaction(async (manager) => {
      const existing = await manager.query(
        `SELECT id FROM kh_user_role
         WHERE user_id = $1 AND role_id = $2 AND scope_type = $3
           AND scope_id IS NOT DISTINCT FROM $4`,
        [userId, role[0].id, normalizedScope, normalizedScopeId],
      );
      if (existing[0]) {
        await manager.query(
          `UPDATE kh_user_role SET expires_at = $1 WHERE id = $2`,
          [expiresAt ?? null, existing[0].id],
        );
      } else {
        await manager.query(
          `INSERT INTO kh_user_role(id, user_id, role_id, scope_type, scope_id, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            randomUUID(),
            userId,
            role[0].id,
            normalizedScope,
            normalizedScopeId,
            expiresAt ?? null,
          ],
        );
      }
    });
    await this.writeAudit(operatorId, 'assign_role', 'user', userId, null, {
      roleCode,
      scopeType: normalizedScope,
      scopeId: normalizedScopeId,
      expiresAt: expiresAt?.toISOString() ?? null,
    });
    this.invalidateUser(userId);
    return {
      userId,
      roleCode,
      scopeType: normalizedScope,
      scopeId: normalizedScopeId,
    };
  }

  async revokeRole(
    operatorId: string,
    userId: string,
    roleCode: string,
    scopeType = 'global',
    scopeId?: string | null,
  ) {
    const operator = await this.assertAdmin(
      operatorId,
      'system:user_role_manage',
    );
    if (roleCode === 'default_user') {
      throw new BadRequestException('注册用户的默认全权限角色不能撤销');
    }
    if (roleCode === 'platform_admin' && !operator.isSystemAdmin) {
      throw new ForbiddenException('只有平台管理员可以撤销平台管理员角色');
    }
    if (roleCode === 'platform_admin' && scopeType !== 'global') {
      throw new BadRequestException('平台管理员角色只能使用 global 作用域');
    }
    if (roleCode === 'platform_admin') {
      const activeAssignments = await this.em.query(
        `SELECT COUNT(*)::int AS count
         FROM kh_user_role ur
         JOIN kh_role r ON r.id = ur.role_id
         WHERE r.code = 'platform_admin'
           AND ur.scope_type = 'global'
           AND ur.scope_id IS NULL
           AND (ur.expires_at IS NULL OR ur.expires_at > NOW())`,
      );
      const targetAssignments = await this.em.query(
        `SELECT 1
         FROM kh_user_role ur
         JOIN kh_role r ON r.id = ur.role_id
         WHERE r.code = 'platform_admin'
           AND ur.user_id = $1
           AND ur.scope_type = 'global'
           AND ur.scope_id IS NULL
           AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
         LIMIT 1`,
        [userId],
      );
      if (
        targetAssignments[0] &&
        Number(activeAssignments[0]?.count ?? 0) <= 1
      ) {
        throw new BadRequestException('不能撤销最后一个有效的平台管理员');
      }
    }
    await this.em.query(
      `DELETE FROM kh_user_role ur USING kh_role r
       WHERE ur.role_id = r.id AND ur.user_id = $1 AND r.code = $2
         AND ur.scope_type = $3 AND ur.scope_id IS NOT DISTINCT FROM $4`,
      [userId, roleCode, scopeType, scopeId ?? null],
    );
    await this.writeAudit(
      operatorId,
      'revoke_role',
      'user',
      userId,
      { roleCode, scopeType, scopeId: scopeId ?? null },
      null,
    );
    this.invalidateUser(userId);
    return { userId, roleCode, scopeType, scopeId: scopeId ?? null };
  }

  async listDocumentAcl(operatorId: string, documentId: string) {
    const context = await this.resolveUserContext(operatorId);
    await this.assertDocumentAclManager(documentId, context);
    return this.em.query(
      `SELECT id, document_id AS "documentId", principal_type AS "principalType",
              principal_id AS "principalId", role_id AS "roleId",
              permission_code AS "permissionCode", effect, expires_at AS "expiresAt",
              enabled, created_by AS "createdBy", created_at AS "createdAt"
       FROM kh_document_acl WHERE document_id = $1 ORDER BY created_at DESC`,
      [documentId],
    );
  }

  /** 写入 ACL，同时维护文档索引使用的扁平授权字段。 */
  async upsertDocumentAcl(
    operatorId: string,
    documentId: string,
    input: {
      principalType: 'user' | 'role' | 'team';
      principalId: string;
      permissionCode?: string;
      effect?: 'allow' | 'deny';
      expiresAt?: Date | null;
    },
  ) {
    const context = await this.resolveUserContext(operatorId);
    await this.assertDocumentAclManager(documentId, context);
    if (
      !['user', 'role', 'team'].includes(input.principalType) ||
      !input.principalId?.trim()
    ) {
      throw new BadRequestException('ACL 主体类型或主体 ID 无效');
    }
    const permissionCode = input.permissionCode?.trim() || 'read';
    const effect = input.effect ?? 'allow';
    if (input.expiresAt) {
      throw new BadRequestException(
        '当前索引授权不支持自动过期，请创建无到期时间的授权并在不需要时主动撤销',
      );
    }
    if (effect !== 'allow') {
      throw new BadRequestException(
        '当前索引权限模型仅支持 allow ACL，deny 规则需在统一策略引擎中启用后使用',
      );
    }
    const principalId = input.principalId.trim();
    const id = await this.em.transaction(async (manager) => {
      // Serialize ACL writes with the flattened document permissions they maintain.
      await manager.query('SELECT id FROM kh_document WHERE id = $1 FOR UPDATE', [documentId]);
      const [acl] = await manager.query(
        `WITH saved AS (
           INSERT INTO kh_document_acl(id, document_id, principal_type, principal_id, permission_code, effect, expires_at, created_by, enabled)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
           ON CONFLICT (document_id, principal_type, principal_id, permission_code)
           DO UPDATE SET effect = EXCLUDED.effect, expires_at = EXCLUDED.expires_at, created_by = EXCLUDED.created_by, enabled = true
           RETURNING id
         ) SELECT id FROM saved`,
        [randomUUID(), documentId, input.principalType, principalId, permissionCode, effect, null, operatorId],
      );
      if (effect === 'allow' && permissionCode === 'read') {
        const field = this.documentAclField(input.principalType);
        await manager.query(
          `UPDATE kh_document
           SET ${field} = CASE WHEN ${field} ? $1 THEN ${field} ELSE ${field} || jsonb_build_array($1::text) END,
               permission_version = permission_version + 1,
               updated_at = NOW()
           WHERE id = $2`,
          [principalId, documentId],
        );
      }
      return acl.id;
    });
    await this.writeAudit(
      operatorId,
      'upsert_acl',
      'document',
      documentId,
      null,
      {
        principalType: input.principalType,
        principalId: input.principalId.trim(),
        permissionCode,
        effect,
        expiresAt: null,
      },
    );
    await this.triggerPermissionIndexSync(documentId);
    return { id, documentId, ...input, permissionCode, effect };
  }

  async removeDocumentAcl(operatorId: string, aclId: string) {
    const context = await this.resolveUserContext(operatorId);
    const existing = await this.em.query(
      `SELECT document_id AS "documentId" FROM kh_document_acl WHERE id = $1 AND enabled = true`,
      [aclId],
    );
    if (!existing[0]) throw new BadRequestException('ACL 记录不存在');
    await this.assertDocumentAclManager(existing[0].documentId, context);
    const row = await this.em.transaction(async (manager) => {
      const documentId = existing[0].documentId;
      await manager.query('SELECT id FROM kh_document WHERE id = $1 FOR UPDATE', [documentId]);
      // The outer SELECT returns rows only. PostgreSQL's raw UPDATE result
      // from TypeORM contains both the returned rows and the affected count.
      const [removed] = await manager.query(
        `WITH revoked AS (
           UPDATE kh_document_acl SET enabled = false
           WHERE id = $1 AND document_id = $2 AND enabled = true
           RETURNING id, document_id AS "documentId", principal_type AS "principalType",
                     principal_id AS "principalId", permission_code AS "permissionCode", effect
         ) SELECT * FROM revoked`,
        [aclId, documentId],
      );
      if (!removed) throw new BadRequestException('ACL 记录不存在');
      if (removed.effect === 'allow' && removed.permissionCode === 'read') {
        const field = this.documentAclField(removed.principalType);
        await manager.query(
          `UPDATE kh_document
           SET ${field} = COALESCE(${field}, '[]'::jsonb) - $1::text,
               permission_version = permission_version + 1,
               updated_at = NOW()
           WHERE id = $2`,
          [removed.principalId, documentId],
        );
      }
      return removed;
    });
    await this.writeAudit(operatorId, 'remove_acl', 'acl', aclId, null, {
      enabled: false,
    });
    await this.triggerPermissionIndexSync(row.documentId);
    return {
      id: row.id,
      documentId: row.documentId,
      principalType: row.principalType,
      principalId: row.principalId,
      permissionCode: row.permissionCode,
      enabled: false,
    };
  }

  private documentAclField(principalType: 'user' | 'role' | 'team') {
    if (principalType === 'user') return 'allowed_user_ids';
    if (principalType === 'role') return 'allowed_role_codes';
    return 'allowed_team_ids';
  }

  private async triggerPermissionIndexSync(documentId: string) {
    if (!this.pipelinePublisher) return;
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id: documentId, deleted: false },
    });
    if (!doc || doc.status !== DocumentStatus.Published) return;
    try {
      await this.pipelinePublisher.afterPublish(doc);
    } catch (error) {
      this.logger.warn(
        `文档权限变更后的索引同步投递失败：documentId=${documentId}, error=${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async assertDocumentAclManager(
    documentId: string,
    context: RbacUserContext,
  ) {
    const doc = await this.em.findOne(DocumentEntity, {
      where: { id: documentId, deleted: false },
    });
    if (!doc || !this.canAccessDocument(doc, 'manage_acl', context)) {
      throw new ForbiddenException('当前用户没有管理该文档授权的权限');
    }
  }

  private async writeAudit(
    operatorId: string,
    action: string,
    targetType: string,
    targetId: string,
    beforeData: Record<string, unknown> | null,
    afterData: Record<string, unknown> | null,
  ) {
    try {
      await this.em.save(RbacAuditLogEntity, {
        id: randomUUID(),
        operatorId,
        action,
        targetType,
        targetId,
        beforeData,
        afterData,
      });
    } catch (error) {
      this.logger.error(
        `RBAC 审计日志写入失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async assertAdmin(
    operatorId: string | null | undefined,
    permission = 'system:role_manage',
  ) {
    const context = await this.resolveUserContext(operatorId);
    if (!context.isSystemAdmin && !this.hasPermission(context, permission)) {
      throw new ForbiddenException('当前用户没有 RBAC 管理权限');
    }
    return context;
  }

  private normalize(value?: string | null) {
    const normalized = String(value ?? '').trim();
    return normalized || '';
  }

  private grantAppliesToDocument(
    grant: RbacRoleGrant,
    doc: Pick<DocumentEntity, 'id' | 'teamId'>,
  ) {
    if (grant.scopeType === 'global') return true;
    if (grant.scopeType === 'team')
      return Boolean(doc.teamId && grant.scopeId === String(doc.teamId));
    if (grant.scopeType === 'document') return grant.scopeId === String(doc.id);
    // 知识库作用域需要文档补充 knowledgeBaseId 后才能精确判断；当前不放宽访问。
    return false;
  }
}

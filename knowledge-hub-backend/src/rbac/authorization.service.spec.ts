import { DocumentStatus } from '../document/entities/document.entity';
import { AuthorizationService } from './authorization.service';
import { RBAC_PERMISSIONS, type RbacUserContext } from './rbac.types';

describe('AuthorizationService', () => {
  const baseContext = (
    overrides: Partial<RbacUserContext> = {},
  ): RbacUserContext => ({
    userId: 'u1',
    roleCodes: [],
    permissionCodes: [],
    teamIds: [],
    roleIds: [],
    roleGrants: [],
    isSystemAdmin: false,
    permissionVersion: 1,
    ...overrides,
  });

  const doc = {
    id: 'd1',
    status: DocumentStatus.Published,
    isPublic: false,
    visibility: 'private',
    createBy: 'owner',
    authorId: 'owner',
    teamId: 'team-a',
    allowedRoleCodes: ['editor'],
    allowedUserIds: [],
    allowedTeamIds: [],
  } as const;

  it('grants only assigned role permissions to an active registered user', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ id: 'u1' }])
      .mockResolvedValueOnce([
        {
          role_id: 'default-role',
          role_code: 'default_user',
          permission_code: 'dashboard:view',
          scope_type: 'global',
          scope_id: null,
          expires_at: null,
        },
      ]);
    const service = new AuthorizationService({ query } as never);

    await expect(service.resolveUserContext('u1')).resolves.toMatchObject({
      userId: 'u1',
      roleCodes: ['default_user'],
      permissionCodes: ['dashboard:view'],
      isSystemAdmin: false,
    });
    await expect(service.resolveRetrievalContext('u1')).resolves.toMatchObject({
      permissionCodes: ['dashboard:view'],
      isSystemAdmin: false,
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('does not grant permissions to an unknown or inactive user', async () => {
    const query = jest.fn().mockResolvedValueOnce([]);
    const service = new AuthorizationService({ query } as never);

    await expect(
      service.resolveUserContext('disabled-user'),
    ).resolves.toMatchObject({
      permissionCodes: [],
      isSystemAdmin: false,
    });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('allows public documents to a user with search permission', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    expect(
      service.canAccessDocument(
        { ...doc, isPublic: true, visibility: 'public' },
        'search',
        baseContext({ permissionCodes: [RBAC_PERMISSIONS.DOCUMENT_SEARCH] }),
      ),
    ).toBe(true);
  });

  it('does not let an owner bypass action permissions in strict RBAC mode', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    expect(
      service.canAccessDocument(
        { ...doc, createBy: 'u1', authorId: 'u1' },
        'delete',
        baseContext({
          roleCodes: ['default_user'],
          permissionCodes: [RBAC_PERMISSIONS.DOCUMENT_READ],
        }),
      ),
    ).toBe(false);
  });

  it('applies team-scoped role grants only to matching documents', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    const context = baseContext({
      roleCodes: ['editor'],
      permissionCodes: [RBAC_PERMISSIONS.DOCUMENT_READ],
      teamIds: ['team-a'],
      roleGrants: [
        {
          roleId: 'r1',
          roleCode: 'editor',
          scopeType: 'team',
          scopeId: 'team-a',
        },
      ],
    });
    expect(service.canAccessDocument(doc, 'read', context)).toBe(true);
    expect(
      service.canAccessDocument(
        { ...doc, teamId: 'team-b', allowedRoleCodes: [] },
        'read',
        context,
      ),
    ).toBe(false);
  });

  it('allows an owner with action permission and rejects another user', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    const permissionCodes = [RBAC_PERMISSIONS.DOCUMENT_DELETE];
    expect(
      service.canAccessDocument(
        { ...doc, createBy: 'u1', authorId: 'u1' },
        'delete',
        baseContext({ permissionCodes }),
      ),
    ).toBe(true);
    expect(
      service.canAccessDocument(
        doc,
        'delete',
        baseContext({ permissionCodes }),
      ),
    ).toBe(false);
  });

  it('allows platform administrators to manage any document', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    expect(
      service.canAccessDocument(
        doc,
        'delete',
        baseContext({ isSystemAdmin: true }),
      ),
    ).toBe(true);
  });

  it('fails closed when RBAC is unavailable', () => {
    const service = new AuthorizationService({ query: jest.fn() } as never);
    const context = baseContext();
    expect(service.canAccessDocument(doc, 'read', context)).toBe(false);
    expect(
      service.canAccessDocument(
        { ...doc, isPublic: true, visibility: 'public' },
        'read',
        context,
      ),
    ).toBe(false);
  });

  it('does not allow delegated role managers to grant platform_admin', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ id: 'platform-role' }]);
    const service = new AuthorizationService({ query } as never);
    jest.spyOn(service, 'resolveUserContext').mockResolvedValue(
      baseContext({
        permissionCodes: ['system:user_role_manage'],
        isSystemAdmin: false,
      }),
    );

    await expect(
      service.assignRole('operator', 'target', 'platform_admin'),
    ).rejects.toThrow('只有平台管理员可以分配系统内置角色');
  });

  it('allows platform_admin only at global scope', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ id: 'platform-role' }]);
    const service = new AuthorizationService({ query } as never);
    jest
      .spyOn(service, 'resolveUserContext')
      .mockResolvedValue(baseContext({ isSystemAdmin: true }));

    await expect(
      service.assignRole(
        'operator',
        'target',
        'platform_admin',
        'team',
        'team-a',
      ),
    ).rejects.toThrow('平台管理员角色只能使用 global 作用域');
  });

  it('does not revoke the final active platform administrator', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{ count: 1 }])
      .mockResolvedValueOnce([{ exists: 1 }]);
    const service = new AuthorizationService({ query } as never);
    jest
      .spyOn(service, 'resolveUserContext')
      .mockResolvedValue(baseContext({ isSystemAdmin: true }));

    await expect(
      service.revokeRole('operator', 'target', 'platform_admin'),
    ).rejects.toThrow('不能撤销最后一个有效的平台管理员');
  });
});

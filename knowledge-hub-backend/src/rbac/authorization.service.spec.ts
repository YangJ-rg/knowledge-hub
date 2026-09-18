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
      service.canAccessDocument({ ...doc, teamId: 'team-b' }, 'read', context),
    ).toBe(false);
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
});

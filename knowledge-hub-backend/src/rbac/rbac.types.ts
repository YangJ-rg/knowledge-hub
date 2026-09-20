export const RBAC_PERMISSIONS = {
  DASHBOARD_VIEW: 'dashboard:view',
  CHAT_MODULE_VIEW: 'chat:module_view',
  CHAT_MODULE_USE: 'chat:module_use',
  SEARCH_MODULE_VIEW: 'search:module_view',
  GRAPH_GLOBAL_VIEW: 'graph:global_view',
  GRAPH_NODE_VIEW: 'graph:node_view',
  GRAPH_NODE_MANAGE: 'graph:node_manage',
  DOCUMENT_MODULE_VIEW: 'document:module_view',
  MEMORY_MODULE_VIEW: 'memory:module_view',
  EVALUATION_MODULE_VIEW: 'evaluation:module_view',
  DOCS_VIEW: 'docs:view',
  SYSTEM_MODULE_VIEW: 'system:module_view',
  SYSTEM_PERMISSION_MANAGE: 'system:permission_manage',
  DOCUMENT_READ: 'document:read',
  DOCUMENT_SEARCH: 'document:search',
  DOCUMENT_CREATE: 'document:create',
  DOCUMENT_UPDATE: 'document:update',
  DOCUMENT_DELETE: 'document:delete',
  DOCUMENT_REVIEW: 'document:review',
  DOCUMENT_PUBLISH: 'document:publish',
  DOCUMENT_UNPUBLISH: 'document:unpublish',
  DOCUMENT_ACL: 'document:manage_acl',
  DOCUMENT_READ_ALL: 'document:read_all',
  INDEX_REBUILD: 'index:rebuild',
  PIPELINE_RETRY: 'pipeline:retry',
  GRAPH_READ: 'graph:read',
  GRAPH_MANAGE: 'graph:manage',
  CHAT_READ: 'chat:read',
  CHAT_WRITE: 'chat:write',
  MEMORY_READ: 'memory:read',
  MEMORY_WRITE: 'memory:write',
  MEMORY_DELETE: 'memory:delete',
  EVALUATION_READ: 'evaluation:read',
  EVALUATION_WRITE: 'evaluation:write',
  EVALUATION_RUN: 'evaluation:run',
  EVALUATION_REVIEW: 'evaluation:review',
  CODE_READ: 'code:read',
  CODE_MANAGE: 'code:manage',
  SYSTEM_ROLE_MANAGE: 'system:role_manage',
  SYSTEM_USER_ROLE_MANAGE: 'system:user_role_manage',
  MCP_SERVICE_READ: 'mcp:service_read',
  MCP_SERVICE_MANAGE: 'mcp:service_manage',
  MCP_SERVICE_TEST: 'mcp:service_test',
  MCP_SERVICE_USE: 'mcp:service_use',
  MCP_TOOL_MANAGE: 'mcp:tool_manage',
  MCP_AUDIT_READ: 'mcp:audit_read',
  AGENT_AUDIT_READ: 'agent:audit_read',
} as const;

export type RbacAction =
  | 'read'
  | 'search'
  | 'create'
  | 'update'
  | 'delete'
  | 'review'
  | 'publish'
  | 'unpublish'
  | 'manage_acl'
  | 'rebuild';

export interface RbacRoleGrant {
  roleId: string;
  roleCode: string;
  scopeType: 'global' | 'team' | 'knowledge_base' | 'document';
  scopeId: string | null;
  expiresAt?: string | null;
  permissionCode?: string | null;
}

export interface RbacUserContext {
  userId: string | null;
  roleCodes: string[];
  permissionCodes: string[];
  teamIds: string[];
  roleIds: string[];
  roleGrants: RbacRoleGrant[];
  isSystemAdmin: boolean;
  permissionVersion: number;
}

export interface RetrievalPermissionContext extends RbacUserContext {
  /** ES/Neo4j 可直接使用的资源授权字段。 */
  allowedRoleCodes: string[];
  allowedTeamIds: string[];
}

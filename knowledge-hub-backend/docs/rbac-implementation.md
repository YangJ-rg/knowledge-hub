# RBAC 权限体系实现说明

## 1. 认证与身份

后端通过全局 `AuthGuard` 解析 `Authorization: Bearer <JWT>`，JWT 使用 HS256 签名，用户主键来自 `sub`。只有显式开启 `TRUSTED_USER_HEADER_ENABLED=true` 时，才允许内网网关注入 `x-user-id`；业务接口不再把请求中的 `userId` 当作可信身份。要实现“未登录不可访问任何业务模块”，运行环境必须设置 `AUTH_REQUIRED=true`，并配置长度不少于 32 位的 `JWT_SECRET`；前端路由守卫负责页面拦截，后端 `AuthGuard` 负责 API 层兜底。

`PermissionGuard` 读取 `@RequirePermission(...)` 元数据，调用 `AuthorizationService` 校验角色权限。角色和团队上下文优先来自认证 Token，文档列表、详情、检索和会话接口会校验请求中的用户 ID 是否与登录身份一致。

前端提供 `/login` 和 `/register` 两个入口，注册用户需要填写用户名、密码、确认密码，可补充姓名和企业邮箱。注册成功后后端使用 scrypt 保存密码摘要，并自动授予 `viewer` 全局只读角色，随后返回 JWT 完成自动登录；用户名和邮箱均会做唯一性校验。

## 2. 数据模型

| 表 | 用途 |
| --- | --- |
| `kh_role` | 角色定义、启停状态、系统角色标记 |
| `kh_permission` | 资源/动作权限编码，支持启停 |
| `kh_role_permission` | 角色与权限的多对多关系 |
| `kh_user_role` | 用户角色分配，支持 global/team/knowledge_base/document 作用域和过期时间 |
| `kh_document_acl` | 文档级 user/role/team allow 授权 |
| `kh_rbac_audit_log` | 角色分配、撤销和 ACL 变更审计 |

`kh_user_role` 使用独立 UUID 主键和表达式唯一索引，允许 global 作用域的 `scope_id` 为 NULL；非 global 作用域必须有 `scope_id`。

## 3. 文档与检索权限

文档权限判断顺序为：系统管理员 → RBAC 动作权限 → 文档公开状态 → 作者/创建人 → ACL 用户 → 有效角色作用域 → 团队授权 → `read_all`。草稿默认不进入普通用户的读取和检索结果。

权限字段会同步写入 ES `kh_chunk`、ES `kh_document` 和 Neo4j `Document` 节点。文档可见性、允许用户/角色/团队发生变化时，已发布文档会重新触发索引管线，避免权限字段长期滞后。

Neo4j 图谱概览、节点列表、热门节点和最近节点均过滤不可见文档及其关联实体；代码图谱和图谱写操作需要单独的 graph/code 权限。

## 4. 接口权限范围

- 文档：`document:read/search/create/update/delete/publish/manage_acl`
- 图谱与代码：`graph:read/manage`、`code:read/manage`
- 会话与记忆：`chat:read/write`、`memory:read/write/delete`
- 评测：`evaluation:read/write/run/review`
- 系统管理：`system:role_manage`、`system:user_role_manage`

会话详情、消息、问答记录和用户记忆均按当前用户隔离；评测、图谱同步、代码同步等管理接口由全局认证和权限 Guard 保护。

## 5. 失败策略与运维

RBAC 数据库读取失败时，私有资源采用 Fail-Closed，仅允许读取公开文档；管理员操作直接拒绝并记录告警。权限变更会清理当前实例的用户权限缓存，缓存 TTL 为 60 秒。多实例部署建议进一步接入 Redis Pub/Sub 广播缓存失效事件。

所有角色和 ACL 变更写入 `kh_rbac_audit_log`，管理员可通过 `GET /rbac/audit-logs` 查询最近审计记录。

## 6. 上线检查

1. 执行 `pnpm migration:run`。
2. 配置 `AUTH_REQUIRED=true`、`JWT_SECRET`，生产环境关闭 `TRUSTED_USER_HEADER_ENABLED`。
3. 确认 API 网关已将合法 JWT 透传到后端。
4. 为 viewer/editor/publisher/knowledge_admin/system_admin 分配角色并验证权限矩阵。
5. 验证文档授权变更后 ES、Neo4j 检索结果立即收敛。

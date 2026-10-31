import { IntentRunEntity } from '../intent/entities/intent-run.entity';
import { MongooseModuleOptions } from '@nestjs/mongoose';
import { ConfigService, registerAs } from '@nestjs/config';
import { TypeOrmModuleOptions } from '@nestjs/typeorm';
import { ChatMessageEntity } from '../chat/entities/chat-message.entity';
import { ChatSessionEntity } from '../chat/entities/chat-session.entity';
import { ChatContextSnapshotEntity } from '../chat/entities/chat-context-snapshot.entity';
import { QaRecordEntity } from '../chat/entities/qa-record.entity';
import { DocumentEntity } from '../document/entities/document.entity';
import { DocumentUploadTaskEntity } from '../document/entities/document-upload-task.entity';
import { UserMemoryEntity } from '../memory/entities/user-memory.entity';
import { MqOutboxEntity } from '../mq/entities/mq-outbox.entity';
import { EvaluationExperimentEntity } from '../evaluation/entities/evaluation-experiment.entity';
import { EvaluationCaseEntity } from '../evaluation/entities/evaluation-case.entity';
import { EvaluationDatasetSyncEntity } from '../evaluation/entities/evaluation-sync.entity';
import { EvaluationRunEntity } from '../evaluation/entities/evaluation-run.entity';
import { EvaluationRunItemEntity } from '../evaluation/entities/evaluation-run-item.entity';
import { CodeRepositoryEntity } from '../code/entities/code-repository.entity';
import { CodeSymbolEntity } from '../code/entities/code-symbol.entity';
import { CodeRelationEntity } from '../code/entities/code-relation.entity';
import { CodeEvidenceEntity } from '../code/entities/code-evidence.entity';
import { RoleEntity } from '../rbac/entities/role.entity';
import { PermissionEntity } from '../rbac/entities/permission.entity';
import { RolePermissionEntity } from '../rbac/entities/role-permission.entity';
import { UserRoleEntity } from '../rbac/entities/user-role.entity';
import { DocumentAclEntity } from '../rbac/entities/document-acl.entity';
import { RbacAuditLogEntity } from '../rbac/entities/rbac-audit-log.entity';
import { AuthUserEntity } from '../auth/entities/auth-user.entity';
import { CodeAnalysisTaskEntity } from '../code/entities/code-analysis-task.entity';
import { AgentAuditLogEntity } from '../security/entities/agent-audit-log.entity';
import { McpServiceEntity } from '../mcp/entities/mcp-service.entity';
import { McpAuditLogEntity } from '../mcp/entities/mcp-audit-log.entity';
import { McpToolCatalogEntity } from '../mcp/entities/mcp-tool-catalog.entity';
import { McpPendingCallEntity } from '../mcp/entities/mcp-pending-call.entity';
import { PublishedMcpAppEntity } from '../mcp/entities/published-mcp-app.entity';
import { PublishedMcpResourceEntity } from '../mcp/entities/published-mcp-resource.entity';
import { PublishedMcpCredentialEntity } from '../mcp/entities/published-mcp-credential.entity';
import { PublishedMcpAuditLogEntity } from '../mcp/entities/published-mcp-audit-log.entity';
import { PublishedMcpToolEntity } from '../mcp/entities/published-mcp-tool.entity';
import { SkillEntity } from '../skill/entities/skill.entity';
import { SkillAuditEntity } from '../skill/entities/skill-audit.entity';

export interface PostgresConfig {
  host: string;
  port: number;
  username: string;
  password: string;
  database: string;
}

export interface MongoConfig {
  uri: string;
}

const POSTGRES_CONFIG_NAMESPACE = 'postgres';
const MONGO_CONFIG_NAMESPACE = 'mongo';

/**
 * 注册 Postgres 配置命名空间。
 *
 * 触发时机：
 * - 应用启动时由 `ConfigModule` 执行；
 * - 执行结果会缓存到 `postgres` 命名空间，供 TypeORM 配置工厂统一读取。
 *
 * 这里不直接返回 TypeORM 选项，而是只保留“环境变量 -> 业务无关配置值”的映射，
 * 这样做可以把原始配置采集和框架选项组装拆开，后续如果连接层有变更，
 * 不需要再回头修改每个环境变量的默认值定义。
 */
export const postgresConfig = registerAs(
  POSTGRES_CONFIG_NAMESPACE,
  (): PostgresConfig => ({
    // `POSTGRES_PORT` 来自环境变量时一定是字符串，这里提前转成 number，
    // 避免后面组装 TypeORM 配置时在多个地方重复做类型转换。
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    username: process.env.POSTGRES_USER ?? 'user',
    password: process.env.POSTGRES_PASSWORD ?? '',
    database: process.env.POSTGRES_DB ?? 'knowledge_hub',
  }),
);

/**
 * 注册 Mongo 配置命名空间。
 *
 * 这里保留一个完整连接串而不是拆成 host / port / user / password，
 * 是因为当前 Mongoose 接入方式直接消费 `uri`，并且认证库、查询参数、
 * `authSource` 等信息都已经编码在连接串里，拆开反而会增加组装复杂度。
 */
export const mongoConfig = registerAs(
  MONGO_CONFIG_NAMESPACE,
  (): MongoConfig => ({
    uri: process.env.MONGO_URI ?? 'mongodb://localhost:27017/knowledge_hub',
  }),
);

/**
 * `ConfigModule` 的统一加载列表。
 *
 * `app.module.ts` 只需要展开这个数组，就能一次性注册数据库相关配置。
 * 这样做的好处是：
 * - `AppModule` 保持“装配层”角色，不再知道每个数据库配置的内部细节；
 * - 后面如果新增 Redis、向量库等配置，可以继续沿用同一入口扩展。
 */
export const databaseConfigLoaders = [postgresConfig, mongoConfig];

/**
 * 把 `postgres` 命名空间配置转换成 TypeORM 需要的模块选项。
 *
 * 数据流：
 * 1. 从 `ConfigService` 中读取前面注册好的 `postgres` 配置对象；
 * 2. 校验配置是否已成功加载；
 * 3. 补齐 TypeORM 启动所需的静态项，例如实体列表和 `synchronize` 开关；
 * 4. 将最终结果交给 `TypeOrmModule.forRootAsync()` 使用。
 *
 * 参数说明：
 * - `config`：Nest 启动阶段注入的全局配置服务，不直接依赖 `process.env`，
 *   这样可以确保所有来源都先经过 `ConfigModule` 的统一管理。
 *
 * 失败语义：
 * - 如果这里拿不到 `postgres` 配置，说明 `ConfigModule` 注册链路异常，
 *   属于启动级错误，应立即抛错阻止应用继续运行，而不是等到数据库首次访问时再暴露问题。
 */
export function createPostgresModuleOptions(
  config: ConfigService,
): TypeOrmModuleOptions {
  // `ConfigService.get()` 读取的是配置命名空间路径，例如 `postgres.host` 或整个 `postgres` 对象；
  // 不能传 `registerAs().KEY`，因为 `KEY` 是给依赖注入使用的 provider token，不是配置路径。
  const postgres = config.get<PostgresConfig>(POSTGRES_CONFIG_NAMESPACE);

  if (!postgres) {
    throw new Error('Postgres 配置未加载');
  }

  return {
    type: 'postgres',
    host: postgres.host,
    port: postgres.port,
    username: postgres.username,
    password: postgres.password,
    database: postgres.database,
    entities: [
      IntentRunEntity,
      DocumentEntity,
      DocumentUploadTaskEntity,
      MqOutboxEntity,
      ChatSessionEntity,
      ChatMessageEntity,
      ChatContextSnapshotEntity,
      QaRecordEntity,
      UserMemoryEntity,
      EvaluationExperimentEntity,
      EvaluationCaseEntity,
      EvaluationDatasetSyncEntity,
      EvaluationRunEntity,
      EvaluationRunItemEntity,
      CodeRepositoryEntity,
      CodeSymbolEntity,
      CodeRelationEntity,
      CodeEvidenceEntity,
      RoleEntity,
      PermissionEntity,
      RolePermissionEntity,
      UserRoleEntity,
      DocumentAclEntity,
      RbacAuditLogEntity,
      AuthUserEntity,
      CodeAnalysisTaskEntity,
      AgentAuditLogEntity,
      McpServiceEntity,
      McpAuditLogEntity,
      McpToolCatalogEntity,
      McpPendingCallEntity,
      PublishedMcpAppEntity,
      PublishedMcpResourceEntity,
      PublishedMcpCredentialEntity,
      PublishedMcpAuditLogEntity,
      PublishedMcpToolEntity,
      SkillEntity,
      SkillAuditEntity,
    ],
    synchronize: false,
  };
}

/**
 * 把 `mongo` 命名空间配置转换成 Mongoose 需要的模块选项。
 *
 * 触发时机与 Postgres 类似：
 * - `MongooseModule.forRootAsync()` 在应用启动时调用这个工厂；
 * - 返回结果直接决定 Mongo 连接初始化参数。
 *
 * 这里当前只返回 `uri`，是因为现阶段项目没有额外的 Mongoose 连接选项需求。
 * 如果后续要增加超时、连接池、SSL 等参数，优先继续在这里集中组装，
 * 保持 `app.module.ts` 不被具体数据库细节污染。
 */
export function createMongoModuleOptions(
  config: ConfigService,
): MongooseModuleOptions {
  const mongo = config.get<MongoConfig>(MONGO_CONFIG_NAMESPACE);

  if (!mongo) {
    throw new Error('Mongo 配置未加载');
  }

  return {
    uri: mongo.uri,
  };
}

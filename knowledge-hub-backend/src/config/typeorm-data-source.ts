import { IntentRunEntity } from '../intent/entities/intent-run.entity';
import 'reflect-metadata';
import { join } from 'node:path';
import { DataSource } from 'typeorm';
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
import { CodeAnalysisTaskEntity } from '../code/entities/code-analysis-task.entity';
import { AgentAuditLogEntity } from '../security/entities/agent-audit-log.entity';
import { McpServiceEntity } from '../mcp/entities/mcp-service.entity';
import { McpAuditLogEntity } from '../mcp/entities/mcp-audit-log.entity';
import { McpToolCatalogEntity } from '../mcp/entities/mcp-tool-catalog.entity';
import { PublishedMcpAppEntity } from '../mcp/entities/published-mcp-app.entity';
import { PublishedMcpResourceEntity } from '../mcp/entities/published-mcp-resource.entity';
import { PublishedMcpCredentialEntity } from '../mcp/entities/published-mcp-credential.entity';
import { PublishedMcpAuditLogEntity } from '../mcp/entities/published-mcp-audit-log.entity';
import { PublishedMcpToolEntity } from '../mcp/entities/published-mcp-tool.entity';
import { SkillEntity } from '../skill/entities/skill.entity';
import { SkillAuditEntity } from '../skill/entities/skill-audit.entity';

export default new DataSource({
  type: 'postgres',
  host: process.env.POSTGRES_HOST ?? 'localhost',
  port: Number(process.env.POSTGRES_PORT ?? 5432),
  username: process.env.POSTGRES_USER ?? 'user',
  password: process.env.POSTGRES_PASSWORD ?? '',
  database: process.env.POSTGRES_DB ?? 'knowledge_hub',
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
    CodeAnalysisTaskEntity,
    AgentAuditLogEntity,
    McpServiceEntity,
    McpAuditLogEntity,
    McpToolCatalogEntity,
    PublishedMcpAppEntity,
    PublishedMcpResourceEntity,
    PublishedMcpCredentialEntity,
    PublishedMcpAuditLogEntity,
    PublishedMcpToolEntity,
    SkillEntity,
    SkillAuditEntity,
  ],
  migrations: [join(__dirname, '../migrations/*{.ts,.js}')],
  synchronize: false,
});

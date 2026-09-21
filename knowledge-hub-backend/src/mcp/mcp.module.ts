import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { McpServiceEntity } from './entities/mcp-service.entity';
import { McpAuditLogEntity } from './entities/mcp-audit-log.entity';
import { McpToolCatalogEntity } from './entities/mcp-tool-catalog.entity';
import { McpController } from './mcp.controller';
import { McpServerController } from './mcp-server.controller';
import { McpServerService } from './mcp-server.service';
import { McpClientService } from './mcp-client.service';
import { McpServiceConfigService } from './mcp-service-config.service';
import { McpSecretService } from './mcp.secret.service';
import { McpAgentService } from './mcp-agent.service';
import { McpToolRegistryService } from './mcp-tool-registry.service';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { MemoryModule } from '../memory/memory.module';
import { McpEndpointPolicyService } from './mcp-endpoint-policy.service';
import { McpPendingCallEntity } from './entities/mcp-pending-call.entity';
import { McpPendingCallService } from './mcp-pending-call.service';
import { AuthModule } from '../auth/auth.module';
import { DocumentModule } from '../document/document.module';
import { PublishedMcpAppEntity } from './entities/published-mcp-app.entity';
import { PublishedMcpResourceEntity } from './entities/published-mcp-resource.entity';
import { PublishedMcpCredentialEntity } from './entities/published-mcp-credential.entity';
import { PublishedMcpAuditLogEntity } from './entities/published-mcp-audit-log.entity';
import { PublishedMcpToolEntity } from './entities/published-mcp-tool.entity';
import { PublishedMcpAppService } from './published-mcp-app.service';
import { PublishedMcpAppController } from './published-mcp-app.controller';
import { PublishedMcpServerService } from './published-mcp-server.service';
import { PublishedMcpServerController } from './published-mcp-server.controller';

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      McpServiceEntity,
      McpAuditLogEntity,
      McpToolCatalogEntity,
      McpPendingCallEntity,
      PublishedMcpAppEntity,
      PublishedMcpResourceEntity,
      PublishedMcpCredentialEntity,
      PublishedMcpAuditLogEntity,
      PublishedMcpToolEntity,
    ]),
    RetrievalModule,
    MemoryModule,
    AuthModule,
    DocumentModule,
  ],
  controllers: [McpController, McpServerController, PublishedMcpAppController, PublishedMcpServerController],
  providers: [
    McpServiceConfigService,
    McpSecretService,
    McpServerService,
    McpClientService,
    McpToolRegistryService,
    McpAgentService,
    McpEndpointPolicyService,
    McpPendingCallService,
    PublishedMcpAppService,
    PublishedMcpServerService,
  ],
  exports: [
    McpServiceConfigService,
    McpServerService,
    McpClientService,
    McpToolRegistryService,
    McpAgentService,
    McpPendingCallService,
  ],
})
export class McpModule {}

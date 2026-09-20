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

@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      McpServiceEntity,
      McpAuditLogEntity,
      McpToolCatalogEntity,
      McpPendingCallEntity,
    ]),
    RetrievalModule,
    MemoryModule,
    AuthModule,
  ],
  controllers: [McpController, McpServerController],
  providers: [
    McpServiceConfigService,
    McpSecretService,
    McpServerService,
    McpClientService,
    McpToolRegistryService,
    McpAgentService,
    McpEndpointPolicyService,
    McpPendingCallService,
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

import { RateLimiter, RateLimitGuard } from './common/security/rate-limit';
import { Module } from '@nestjs/common';
import { join } from 'node:path';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MongooseModule } from '@nestjs/mongoose';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { DocumentModule } from './document/document.module';
import { ChatModule } from './chat/chat.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { GraphModule } from './graph/graph.module';
import { MemoryModule } from './memory/memory.module';
import { StorageModule } from './storage/storage.module';
import appConfig from './config/app.config';
import {
  createMongoModuleOptions,
  createPostgresModuleOptions,
  databaseConfigLoaders,
} from './config/database.config';
import rabbitMqConfig from './config/rabbitmq.config';
import { pipelineConfigLoaders } from './config/pipeline.config';
import rustfsConfig from './config/rustfs.config';
import mineruConfig from './config/mineru.config';
import neo4jConfig from './config/neo4j.config';
import kgConfig from './config/kg.config';
import retrievalConfig from './config/retrieval.config';
import imageOcrConfig from './config/image-ocr.config';
import langfuseConfig from './config/langfuse.config';
import conversationContextConfig from './config/conversation-context.config';
import shortTermMemoryConfig from './config/short-term-memory.config';
import mem0Config from './config/mem0.config';
import codeAnalyzerConfig from './config/code-analyzer.config';
import mcpConfig from './config/mcp.config';
import { McpModule } from './mcp/mcp.module';
import { validateEnv } from './config/env.validation';
import { ApiKeyGuard } from './common/security/api-key.guard';
import { ObservabilityModule } from './observability/observability.module';
import { RedisModule } from './redis/redis.module';
import { EvaluationModule } from './evaluation/evaluation.module';
import { CodeModule } from './code/code.module';
import { RbacModule } from './rbac/rbac.module';
import { AuthGuard } from './common/security/auth.guard';
import { PermissionGuard } from './common/security/permission.guard';
import { AuthModule } from './auth/auth.module';
import agentSecurityConfig from './config/agent-security.config';
import { AgentSecurityModule } from './security/agent-security.module';
import { SkillModule } from './skill/skill.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: join(process.cwd(), '..', '.env'),
      validate: validateEnv,
      load: [
        appConfig,
        ...databaseConfigLoaders,
        rustfsConfig,
        mineruConfig,
        neo4jConfig,
        kgConfig,
        retrievalConfig,
        imageOcrConfig,
        langfuseConfig,
        conversationContextConfig,
        shortTermMemoryConfig,
        mem0Config,
        codeAnalyzerConfig,
        mcpConfig,
        agentSecurityConfig,
        ...pipelineConfigLoaders,
        rabbitMqConfig,
      ],
    }),
    ObservabilityModule,
    RedisModule,
    StorageModule,
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        createPostgresModuleOptions(config),
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createMongoModuleOptions(config),
    }),
    DocumentModule,
    ChatModule,
    DashboardModule,
    GraphModule,
    MemoryModule,
    EvaluationModule,
    CodeModule,
    RbacModule,
    AuthModule,
    AgentSecurityModule,
    McpModule,
    SkillModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    RateLimiter,
    {
      provide: APP_GUARD,
      useClass: ApiKeyGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard,
    },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    {
      provide: APP_GUARD,
      useClass: PermissionGuard,
    },
  ],
})
export class AppModule {}

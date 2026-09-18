import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import neo4j, { Driver, ManagedTransaction } from 'neo4j-driver';
import {
  NEO4J_CONFIG_NAMESPACE,
  type Neo4jConfig,
} from '../config/neo4j.config';

/**
 * Neo4j 底层连接服务。
 *
 * 只负责 driver/session 生命周期和基础 schema 初始化；
 * 具体业务写入放在 GraphSyncService，避免 Cypher 和连接细节散落到各模块。
 */
@Injectable()
export class Neo4jService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(Neo4jService.name);
  private readonly config: Neo4jConfig;
  private driver: Driver | null = null;

  constructor(private readonly configService: ConfigService) {
    const config = this.configService.get<Neo4jConfig>(NEO4J_CONFIG_NAMESPACE);

    if (!config) {
      throw new Error('Neo4j 配置未加载');
    }

    this.config = config;
  }

  get isEnabled() {
    return this.config.enabled;
  }

  get isAvailable() {
    return Boolean(this.driver);
  }

  async onModuleInit() {
    if (!this.config.enabled) {
      this.logger.warn('Neo4j 已禁用，知识图谱同步将跳过');
      return;
    }

    try {
      await this.connect();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Neo4j 不可用，知识图谱同步将跳过：${message}`);
    }
  }

  async onModuleDestroy() {
    await this.driver?.close();
  }

  async executeWrite<T>(
    work: (tx: ManagedTransaction) => Promise<T>,
  ): Promise<T | null> {
    if (!this.driver) return null;

    const session = this.driver.session({ database: this.config.database });
    try {
      return await session.executeWrite(work);
    } finally {
      await session.close();
    }
  }

  async executeRead<T>(
    work: (tx: ManagedTransaction) => Promise<T>,
  ): Promise<T | null> {
    if (!this.driver) return null;

    const session = this.driver.session({ database: this.config.database });
    try {
      return await session.executeRead(work);
    } finally {
      await session.close();
    }
  }

  async ensureConnected() {
    if (!this.config.enabled) return false;
    if (this.driver) return true;

    try {
      await this.connect();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Neo4j 重连失败：${message}`);
      return false;
    }
  }

  private async connect() {
    const driver = neo4j.driver(
      this.config.uri,
      neo4j.auth.basic(this.config.user, this.config.password),
    );

    try {
      await driver.verifyConnectivity();
      this.driver = driver;
      await this.ensureSchema();
      this.logger.log(`Neo4j 已连接：${this.config.uri}`);
    } catch (error) {
      await driver.close();
      this.driver = null;
      throw error;
    }
  }

  private async ensureSchema() {
    await this.executeWrite(async (tx) => {
      await tx.run(
        'CREATE CONSTRAINT kh_document_id IF NOT EXISTS FOR (d:Document) REQUIRE d.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_chunk_id IF NOT EXISTS FOR (c:Chunk) REQUIRE c.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_section_id IF NOT EXISTS FOR (s:Section) REQUIRE s.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_page_id IF NOT EXISTS FOR (p:Page) REQUIRE p.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_block_id IF NOT EXISTS FOR (b:Block) REQUIRE b.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_asset_id IF NOT EXISTS FOR (a:Asset) REQUIRE a.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_entity_id IF NOT EXISTS FOR (e:Entity) REQUIRE e.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_relation_id IF NOT EXISTS FOR (r:Relation) REQUIRE r.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_canonical_entity_key IF NOT EXISTS FOR (ce:CanonicalEntity) REQUIRE ce.key IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_code_repository_id IF NOT EXISTS FOR (r:CodeRepository) REQUIRE r.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_code_file_id IF NOT EXISTS FOR (f:CodeFile) REQUIRE f.id IS UNIQUE',
      );
      await tx.run(
        'CREATE CONSTRAINT kh_code_symbol_id IF NOT EXISTS FOR (s:CodeSymbol) REQUIRE s.id IS UNIQUE',
      );
      await tx.run(
        'CREATE INDEX kh_chunk_document_id IF NOT EXISTS FOR (c:Chunk) ON (c.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_chunk_page_number IF NOT EXISTS FOR (c:Chunk) ON (c.pageNumber)',
      );
      await tx.run(
        'CREATE INDEX kh_chunk_layout_type IF NOT EXISTS FOR (c:Chunk) ON (c.layoutType)',
      );
      await tx.run(
        'CREATE INDEX kh_section_document_id IF NOT EXISTS FOR (s:Section) ON (s.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_page_document_id IF NOT EXISTS FOR (p:Page) ON (p.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_block_document_id IF NOT EXISTS FOR (b:Block) ON (b.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_block_layout_type IF NOT EXISTS FOR (b:Block) ON (b.layoutType)',
      );
      await tx.run(
        'CREATE INDEX kh_asset_document_id IF NOT EXISTS FOR (a:Asset) ON (a.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_asset_type IF NOT EXISTS FOR (a:Asset) ON (a.type)',
      );
      await tx.run(
        'CREATE INDEX kh_entity_document_id IF NOT EXISTS FOR (e:Entity) ON (e.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_entity_name IF NOT EXISTS FOR (e:Entity) ON (e.name)',
      );
      await tx.run(
        'CREATE INDEX kh_entity_canonical_key IF NOT EXISTS FOR (e:Entity) ON (e.canonicalKey)',
      );
      await tx.run(
        'CREATE INDEX kh_relation_document_id IF NOT EXISTS FOR (r:Relation) ON (r.documentId)',
      );
      await tx.run(
        'CREATE INDEX kh_document_build_fingerprint IF NOT EXISTS FOR (d:Document) ON (d.buildFingerprint)',
      );
      await tx.run(
        'CREATE INDEX kh_document_is_public IF NOT EXISTS FOR (d:Document) ON (d.isPublic)',
      );
      await tx.run(
        'CREATE INDEX kh_code_symbol_repository_id IF NOT EXISTS FOR (s:CodeSymbol) ON (s.repositoryId)',
      );
      await tx.run(
        'CREATE INDEX kh_code_symbol_name IF NOT EXISTS FOR (s:CodeSymbol) ON (s.name)',
      );
    });
  }
}

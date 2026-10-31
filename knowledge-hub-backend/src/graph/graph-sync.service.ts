import { createHash, randomUUID } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOpenAI } from '@langchain/openai';
import { KG_CONFIG_NAMESPACE, type KgConfig } from '../config/kg.config';
import type {
  ParsedAsset,
  ParsedBlock,
} from '../document/parser/types/parse-result';
import { DocumentBuildStatusService } from '../pipeline/document-build-status.service';
import { DocumentBuildService } from '../pipeline/document-build.service';
import type { DocumentChunk } from '../pipeline/types/pipeline.types';
import {
  GRAPH_EXTRACTION_PROMPT,
  GRAPH_EXTRACTION_SCHEMA,
  type GraphExtractionStructuredOutput,
} from '../prompts/graph-extraction.prompt';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import { Neo4jService } from './neo4j.service';

interface GraphPage {
  id: string;
  documentId: string;
  pageIndex: number;
  pageNumber: number;
}

interface GraphBlock {
  id: string;
  documentId: string;
  pageId: string | null;
  blockIndex: number;
  type: string;
  layoutType: string | null;
  content: string | null;
  tableHtml: string | null;
  assetPath: string | null;
  textLevel: number | null;
  pageIndex: number | null;
  pageNumber: number | null;
  bbox: number[] | null;
  contentHash: string | null;
}

interface GraphAsset {
  id: string;
  documentId: string;
  blockId: string | null;
  pageId: string | null;
  type: string;
  path: string | null;
  url: string | null;
  pageNumber: number | null;
  pageIndex: number | null;
  contentType: string | null;
  source: string;
}

interface GraphEntity {
  id: string;
  documentId: string;
  name: string;
  normalizedName: string;
  canonicalKey: string;
  entityType: string;
  source: string;
  confidence: number;
  blockId: string | null;
  chunkId: string | null;
}

interface GraphRelation {
  id: string;
  documentId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  source: string;
  confidence: number;
  evidenceText: string | null;
  evidenceStartOffset: number | null;
  evidenceEndOffset: number | null;
  blockId: string | null;
  chunkId: string | null;
}

/**
 * 基础知识图谱同步服务。
 *
 * 当前同步稳定结构：Document / Page / Block / Section / Chunk / Entity / Relation。
 * Entity / Relation 目前先采用确定性规则抽取，后续可以替换或叠加 LLM 抽取器。
 */
@Injectable()
export class GraphSyncService {
  private readonly logger = new Logger(GraphSyncService.name);
  private readonly kgConfig: KgConfig;
  private readonly llmExtractor: ChatOpenAI | null;

  constructor(
    private readonly documentBuildService: DocumentBuildService,
    private readonly buildStatusService: DocumentBuildStatusService,
    private readonly neo4j: Neo4jService,
    configService: ConfigService,
  ) {
    const kgConfig = configService.get<KgConfig>(KG_CONFIG_NAMESPACE);
    if (!kgConfig) {
      throw new Error('KG 配置未加载');
    }

    this.kgConfig = kgConfig;
    this.llmExtractor = this.createLlmExtractor();
  }

  async handleKgSync(
    type: string,
    documentIds?: string[],
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    if (!this.neo4j.isEnabled) {
      this.logger.warn('Neo4j 已禁用，跳过 KG 同步');
      return;
    }
    if (!(await this.neo4j.ensureConnected())) {
      throw new Error('Neo4j 当前不可用，等待 MQ 重试');
    }

    if (type === 'DELETE_BY_DOC_IDS' && documentIds?.length) {
      const failedDocumentIds: string[] = [];
      for (const documentId of documentIds) {
        try {
          await this.deleteDocumentGraph(documentId, pipelineRunId, retryCount);
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.error(
            `KG 图谱删除失败：documentId=${documentId}, ${message}`,
          );
          failedDocumentIds.push(documentId);
        }
      }
      if (failedDocumentIds.length) {
        throw new Error(
          `KG 图谱删除失败：${failedDocumentIds.length}/${documentIds.length}，documentIds=${failedDocumentIds.join(',')}`,
        );
      }
      return;
    }

    if (type !== 'BY_DOC_IDS' || !documentIds?.length) {
      this.logger.warn(`忽略未支持的 KG 消息：type=${type}`);
      return;
    }

    const failedDocumentIds: string[] = [];
    for (const documentId of documentIds) {
      try {
        await this.syncDocumentGraph(documentId, pipelineRunId, retryCount);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`KG 同步失败：documentId=${documentId}, ${message}`);
        failedDocumentIds.push(documentId);
      }
    }

    if (failedDocumentIds.length) {
      throw new Error(
        `KG 同步失败：${failedDocumentIds.length}/${documentIds.length}，documentIds=${failedDocumentIds.join(',')}`,
      );
    }
  }

  async deleteDocumentGraph(
    documentId: string,
    pipelineRunId?: string,
    retryCount = 0,
    recordStatus = true,
  ) {
    const statusId = recordStatus
      ? await this.buildStatusService.start({
          documentId,
          target: 'kg',
          action: 'delete',
          pipelineRunId,
          buildId: randomUUID(),
        })
      : null;

    try {
      await this.deleteDocumentGraphNodes(documentId);
      if (statusId) {
        await this.buildStatusService.markSuccess({ id: statusId, retryCount });
      }
    } catch (error) {
      if (statusId) {
        const message = error instanceof Error ? error.message : String(error);
        await this.buildStatusService.markFailed({
          id: statusId,
          retryCount,
          errorMessage: message,
        });
      }
      throw error;
    }
  }

  private async deleteDocumentGraphNodes(documentId: string) {
    await this.neo4j.executeWrite(async (tx) => {
      await tx.run(
        `
        MATCH (node)
        WHERE (node:Document AND node.id = $documentId)
           OR node.documentId = $documentId
        DETACH DELETE node
        `,
        { documentId },
      );
      await tx.run(`
        MATCH (ce:CanonicalEntity)
        WHERE NOT EXISTS {
          MATCH (:Entity)-[:CANONICAL]->(ce)
        }
        DETACH DELETE ce
      `);
    });
    this.logger.log(`Neo4j 文档图谱已删除：documentId=${documentId}`);
  }

  private async syncDocumentGraph(
    documentId: string,
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    const sourceDoc =
      await this.documentBuildService.loadDocumentById(documentId);
    if (!sourceDoc) {
      this.logger.warn(`KG 同步跳过，文档不存在：documentId=${documentId}`);
      const statusId = await this.buildStatusService.start({
        documentId,
        target: 'kg',
        pipelineRunId,
        buildId: randomUUID(),
      });
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '文档不存在或已删除',
      });
      return;
    }

    const buildFingerprint = this.kgBuildFingerprint(
      this.documentBuildService.buildFingerprint(sourceDoc),
    );
    const successfulKgBuild =
      await this.buildStatusService.findSuccessfulFingerprint(
        documentId,
        'kg',
        buildFingerprint,
      );
    if (
      successfulKgBuild &&
      (await this.hasDocumentGraph(documentId, buildFingerprint, {
        chunkCount: successfulKgBuild.chunkCount ?? 0,
        blockCount: successfulKgBuild.blockCount ?? 0,
        assetCount: this.expectedAssetCount(sourceDoc),
      }))
    ) {
      const statusId = await this.buildStatusService.start({
        documentId,
        target: 'kg',
        pipelineRunId,
        buildId: randomUUID(),
        contentVersion: sourceDoc.contentVersion,
        buildFingerprint,
      });
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '相同 fingerprint 已成功构建',
      });
      this.logger.log(
        `KG 同步跳过：documentId=${documentId}, contentVersion=${sourceDoc.contentVersion ?? 'n/a'}, fingerprint=${buildFingerprint}`,
      );
      return;
    }

    const artifact =
      await this.documentBuildService.buildChunksForDocument(sourceDoc);
    if (!artifact) {
      this.logger.warn(`KG 同步跳过，构建产物为空：documentId=${documentId}`);
      const statusId = await this.buildStatusService.start({
        documentId,
        target: 'kg',
        pipelineRunId,
        buildId: randomUUID(),
        contentVersion: sourceDoc.contentVersion,
        buildFingerprint,
      });
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '构建产物为空',
      });
      return;
    }

    const { document: doc, chunks, contentVersion, buildId } = artifact;
    const sections = this.buildSections(doc.id, chunks);
    const parsedBlocks = this.normalizeParseBlocks(doc.parseBlocks);
    const pages = this.buildPages(doc.id, parsedBlocks, chunks);
    const blocks = this.buildBlocks(doc.id, parsedBlocks);
    const assets = this.buildAssets(
      doc.id,
      this.normalizeParseAssets(doc.parseAssets),
      blocks,
    );
    const statusId = await this.buildStatusService.start({
      documentId: doc.id,
      target: 'kg',
      pipelineRunId,
      buildId,
      contentVersion,
      buildFingerprint,
    });

    let entities: GraphEntity[] = [];
    let relations: GraphRelation[] = [];
    try {
      ({ entities, relations } = await this.extractEntitiesAndRelations(
        doc.id,
        blocks,
        chunks,
      ));
      await this.deleteDocumentGraph(doc.id, pipelineRunId, retryCount, false);
      await this.neo4j.executeWrite(async (tx) => {
        await tx.run(
          `
        MERGE (d:Document {id: $id})
        SET d.title = $title,
            d.summary = $summary,
            d.categoryId = $categoryId,
            d.teamId = $teamId,
            d.authorId = $authorId,
            d.status = $status,
            d.isPublic = $isPublic,
            d.visibility = $visibility,
            d.allowedRoleCodes = $allowedRoleCodes,
            d.allowedUserIds = $allowedUserIds,
            d.allowedTeamIds = $allowedTeamIds,
            d.permissionVersion = $permissionVersion,
            d.publishTime = $publishTime,
            d.contentVersion = $contentVersion,
            d.buildId = $buildId,
            d.buildFingerprint = $buildFingerprint,
            d.parserProvider = $parserProvider,
            d.updatedAt = datetime()
        `,
          {
            id: doc.id,
            title: doc.title,
            summary: doc.summary ?? null,
            categoryId: doc.categoryId ?? null,
            teamId: doc.teamId ?? null,
            authorId: doc.authorId ?? null,
            status: doc.status,
            isPublic: doc.isPublic ?? false,
            visibility: doc.visibility ?? (doc.isPublic ? 'public' : 'private'),
            allowedRoleCodes: doc.allowedRoleCodes ?? [],
            allowedUserIds: doc.allowedUserIds ?? [],
            allowedTeamIds: doc.allowedTeamIds ?? [],
            permissionVersion: doc.permissionVersion ?? 1,
            publishTime: this.toIsoDate(doc.publishTime),
            contentVersion,
            buildId,
            buildFingerprint,
            parserProvider: doc.parseProvider ?? 'builtin',
          },
        );

        for (const page of pages) {
          await tx.run(
            `
          MATCH (d:Document {id: $documentId})
          MERGE (p:Page {id: $id})
          SET p.documentId = $documentId,
              p.pageIndex = $pageIndex,
              p.pageNumber = $pageNumber,
              p.updatedAt = datetime()
          MERGE (d)-[:HAS_PAGE]->(p)
          `,
            page,
          );
        }

        for (const block of blocks) {
          await tx.run(
            `
          MATCH (d:Document {id: $documentId})
          MERGE (b:Block {id: $id})
          SET b.documentId = $documentId,
              b.blockIndex = $blockIndex,
              b.type = $type,
              b.layoutType = $layoutType,
              b.content = $content,
              b.tableHtml = $tableHtml,
              b.assetPath = $assetPath,
              b.textLevel = $textLevel,
              b.pageIndex = $pageIndex,
              b.pageNumber = $pageNumber,
              b.bbox = $bbox,
              b.contentHash = $contentHash,
              b.updatedAt = datetime()
          FOREACH (_ IN CASE WHEN $type = 'table' THEN [1] ELSE [] END | SET b:Table)
          FOREACH (_ IN CASE WHEN $type = 'image' THEN [1] ELSE [] END | SET b:Image)
          FOREACH (_ IN CASE WHEN $type = 'formula' THEN [1] ELSE [] END | SET b:Formula)
          MERGE (d)-[:HAS_BLOCK]->(b)
          WITH b
          OPTIONAL MATCH (p:Page {id: $pageId})
          FOREACH (_ IN CASE WHEN p IS NULL THEN [] ELSE [1] END |
            MERGE (p)-[:HAS_BLOCK]->(b)
          )
          `,
            block,
          );
        }

        for (const asset of assets) {
          await tx.run(
            `
          MATCH (d:Document {id: $documentId})
          MERGE (a:Asset {id: $id})
          SET a.documentId = $documentId,
              a.type = $type,
              a.path = $path,
              a.url = $url,
              a.pageNumber = $pageNumber,
              a.pageIndex = $pageIndex,
              a.contentType = $contentType,
              a.source = $source,
              a.updatedAt = datetime()
          MERGE (d)-[:HAS_ASSET]->(a)
          WITH a
          OPTIONAL MATCH (p:Page {id: $pageId})
          FOREACH (_ IN CASE WHEN p IS NULL THEN [] ELSE [1] END |
            MERGE (p)-[:HAS_ASSET]->(a)
          )
          WITH a
          OPTIONAL MATCH (b:Block {id: $blockId})
          FOREACH (_ IN CASE WHEN b IS NULL THEN [] ELSE [1] END |
            MERGE (b)-[:USES_ASSET]->(a)
          )
          `,
            asset,
          );
        }

        for (const section of sections) {
          await tx.run(
            `
          MATCH (d:Document {id: $documentId})
          MERGE (s:Section {id: $id})
          SET s.documentId = $documentId,
              s.headingPath = $headingPath,
              s.heading = $heading,
              s.level = $level,
              s.updatedAt = datetime()
          MERGE (d)-[:HAS_SECTION]->(s)
          `,
            section,
          );
        }

        for (const chunk of chunks) {
          await tx.run(
            `
          MATCH (d:Document {id: $documentId})
          MERGE (c:Chunk {id: $id})
          SET c.documentId = $documentId,
              c.documentTitle = $documentTitle,
              c.content = $content,
              c.heading = $heading,
              c.headingPath = $headingPath,
              c.blockType = $blockType,
              c.layoutType = $layoutType,
              c.textLevel = $textLevel,
              c.pageNumber = $pageNumber,
              c.pageIndex = $pageIndex,
              c.bbox = $bbox,
              c.chunkIndex = $chunkIndex,
              c.totalChunks = $totalChunks,
              c.chunkLevel = $chunkLevel,
              c.parentChunkId = $parentChunkId,
              c.parentIndex = $parentIndex,
              c.childIndex = $childIndex,
              c.tokenCount = $tokenCount,
              c.contentHash = $contentHash,
              c.contentVersion = $contentVersion,
              c.visibility = $visibility,
              c.allowedRoleCodes = $allowedRoleCodes,
              c.allowedUserIds = $allowedUserIds,
              c.allowedTeamIds = $allowedTeamIds,
              c.permissionVersion = $permissionVersion,
              c.buildId = $buildId,
              c.buildFingerprint = $buildFingerprint,
              c.sourceStartOffset = $sourceStartOffset,
              c.sourceEndOffset = $sourceEndOffset,
              c.parserProvider = $parserProvider,
              c.updatedAt = datetime()
          WITH c
          OPTIONAL MATCH (s:Section {id: $sectionId})
          FOREACH (_ IN CASE WHEN s IS NULL THEN [] ELSE [1] END |
            MERGE (s)-[:HAS_CHUNK]->(c)
          )
          `,
            {
              id: chunk.chunkId,
              documentId: chunk.documentId,
              documentTitle: chunk.documentTitle,
              content: chunk.content,
              heading: chunk.heading ?? null,
              headingPath: chunk.headingPath ?? null,
              blockType: chunk.blockType ?? 'text',
              layoutType: chunk.layoutType ?? null,
              textLevel: chunk.textLevel ?? null,
              pageNumber: chunk.pageNumber ?? null,
              pageIndex: chunk.pageIndex ?? null,
              bbox: chunk.bbox ?? null,
              chunkIndex: chunk.chunkIndex,
              totalChunks: chunk.totalChunks,
              chunkLevel: chunk.chunkLevel ?? 'child',
              parentChunkId: chunk.parentChunkId ?? null,
              parentIndex: chunk.parentIndex ?? null,
              childIndex: chunk.childIndex ?? null,
              tokenCount: chunk.tokenCount,
              contentHash: chunk.contentHash,
              contentVersion: chunk.contentVersion ?? null,
              visibility: chunk.visibility ?? null,
              allowedRoleCodes: chunk.allowedRoleCodes ?? [],
              allowedUserIds: chunk.allowedUserIds ?? [],
              allowedTeamIds: chunk.allowedTeamIds ?? [],
              permissionVersion: chunk.permissionVersion ?? null,
              buildId: chunk.buildId ?? null,
              buildFingerprint,
              sourceStartOffset: chunk.sourceStartOffset,
              sourceEndOffset: chunk.sourceEndOffset,
              parserProvider: chunk.parserProvider ?? 'builtin',
              sectionId: chunk.headingPath
                ? this.sectionId(chunk.documentId, chunk.headingPath)
                : null,
            },
          );

          const blockIds = this.findBlockIdsForChunk(chunk, blocks);
          const pageId =
            chunk.pageIndex != null
              ? this.pageId(chunk.documentId, chunk.pageIndex)
              : null;

          if (pageId) {
            await tx.run(
              `
            MATCH (c:Chunk {id: $chunkId})
            MATCH (p:Page {id: $pageId})
            MERGE (p)-[:HAS_CHUNK]->(c)
            `,
              {
                chunkId: chunk.chunkId,
                pageId,
              },
            );
          }

          if (blockIds.length) {
            await tx.run(
              `
            MATCH (c:Chunk {id: $chunkId})
            UNWIND $blockIds AS blockId
            MATCH (b:Block {id: blockId})
            MERGE (b)-[:HAS_CHUNK]->(c)
            `,
              {
                chunkId: chunk.chunkId,
                blockIds,
              },
            );
          }
        }

        for (const entity of entities) {
          await tx.run(
            `
          MERGE (e:Entity {id: $id})
          SET e.documentId = $documentId,
              e.name = $name,
              e.normalizedName = $normalizedName,
              e.canonicalKey = $canonicalKey,
              e.entityType = $entityType,
              e.source = $source,
              e.confidence = $confidence,
              e.updatedAt = datetime()
          MERGE (ce:CanonicalEntity {key: $canonicalKey})
          SET ce.name = $normalizedName,
              ce.entityType = $entityType,
              ce.updatedAt = datetime()
          MERGE (e)-[:CANONICAL]->(ce)
          WITH e
          OPTIONAL MATCH (b:Block {id: $blockId})
          FOREACH (_ IN CASE WHEN b IS NULL THEN [] ELSE [1] END |
            MERGE (e)-[:MENTIONED_IN]->(b)
          )
          WITH e
          OPTIONAL MATCH (c:Chunk {id: $chunkId})
          FOREACH (_ IN CASE WHEN c IS NULL THEN [] ELSE [1] END |
            MERGE (e)-[:MENTIONED_IN]->(c)
          )
          `,
            entity,
          );
        }

        for (const relation of relations) {
          await tx.run(
            `
          MATCH (s:Entity {id: $sourceEntityId})
          MATCH (t:Entity {id: $targetEntityId})
          MERGE (r:Relation {id: $id})
          SET r.documentId = $documentId,
              r.relationType = $relationType,
              r.source = $source,
              r.confidence = $confidence,
              r.evidenceText = $evidenceText,
              r.evidenceStartOffset = $evidenceStartOffset,
              r.evidenceEndOffset = $evidenceEndOffset,
              r.updatedAt = datetime()
          MERGE (s)-[:RELATES {type: $relationType}]->(t)
          MERGE (s)-[:HAS_RELATION]->(r)
          MERGE (r)-[:TO]->(t)
          WITH r
          OPTIONAL MATCH (b:Block {id: $blockId})
          FOREACH (_ IN CASE WHEN b IS NULL THEN [] ELSE [1] END |
            MERGE (r)-[:EVIDENCED_BY]->(b)
          )
          WITH r
          OPTIONAL MATCH (c:Chunk {id: $chunkId})
          FOREACH (_ IN CASE WHEN c IS NULL THEN [] ELSE [1] END |
            MERGE (r)-[:EVIDENCED_BY]->(c)
          )
          `,
            relation,
          );
        }
      });

      await this.buildStatusService.markSuccess({
        id: statusId,
        chunkCount: chunks.length,
        blockCount: blocks.length,
        retryCount,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        chunkCount: chunks.length,
        blockCount: blocks.length,
        retryCount,
        errorMessage: message,
      });
      throw error;
    }

    this.logger.log(
      `Neo4j 文档图谱同步完成：documentId=${doc.id}, contentVersion=${contentVersion ?? 'n/a'}, buildId=${buildId}, pages=${pages.length}, blocks=${blocks.length}, assets=${assets.length}, sections=${sections.length}, chunks=${chunks.length}, entities=${entities.length}, relations=${relations.length}`,
    );
  }

  private async extractEntitiesAndRelations(
    documentId: string,
    blocks: GraphBlock[],
    chunks: DocumentChunk[],
  ): Promise<{ entities: GraphEntity[]; relations: GraphRelation[] }> {
    const entityByKey = new Map<string, GraphEntity>();
    const relations: GraphRelation[] = [];

    const addEntity = (
      name: string,
      entityType: string,
      source: string,
      blockId: string | null,
      chunkId: string | null,
      confidence?: number,
    ) => {
      const normalizedName = this.normalizeEntityName(name);
      if (!normalizedName) return null;
      const canonicalKey = this.canonicalEntityKey(entityType, normalizedName);

      const key = `${entityType}:${normalizedName}`;
      const existing = entityByKey.get(key);
      if (existing) return existing;

      const entity: GraphEntity = {
        id: this.entityId(documentId, entityType, normalizedName),
        documentId,
        name: normalizedName,
        normalizedName,
        canonicalKey,
        entityType,
        source,
        confidence: confidence ?? (source === 'heading' ? 0.9 : 0.72),
        blockId,
        chunkId,
      };
      entityByKey.set(key, entity);

      return entity;
    };

    for (const chunk of chunks) {
      if (!chunk.heading) continue;
      addEntity(chunk.heading, 'section', 'heading', null, chunk.chunkId);
    }

    for (const block of blocks) {
      if (block.type !== 'table' || !block.tableHtml) continue;
      const rows = this.extractTableRows(block.tableHtml);
      for (const row of rows) {
        if (row.length < 2) continue;
        const evidenceText = row.join(' | ');
        const evidenceStartOffset = block.content
          ? block.content.indexOf(row[0])
          : null;
        const source = addEntity(row[0], 'table_cell', 'table', block.id, null);
        if (!source) continue;

        for (const targetValue of row.slice(1)) {
          const target = addEntity(
            targetValue,
            'table_cell',
            'table',
            block.id,
            null,
          );
          if (!target || target.id === source.id) continue;

          relations.push({
            id: this.relationId(
              documentId,
              source.id,
              target.id,
              'table_association',
              evidenceText,
            ),
            documentId,
            sourceEntityId: source.id,
            targetEntityId: target.id,
            relationType: 'table_association',
            source: 'table',
            confidence: 0.68,
            evidenceText,
            evidenceStartOffset:
              evidenceStartOffset != null && evidenceStartOffset >= 0
                ? evidenceStartOffset
                : null,
            evidenceEndOffset:
              evidenceStartOffset != null && evidenceStartOffset >= 0
                ? evidenceStartOffset + evidenceText.length
                : null,
            blockId: block.id,
            chunkId: null,
          });
        }
      }
    }

    await this.appendLlmEntitiesAndRelations({
      documentId,
      chunks,
      addEntity,
      relations,
    });

    return { entities: [...entityByKey.values()], relations };
  }

  private createLlmExtractor() {
    if (!this.kgConfig.llm.extractionEnabled) return null;

    if (!this.kgConfig.llm.apiKey) {
      this.logger.warn(
        'KG_LLM_EXTRACTION_ENABLED=true 但未配置 KG_LLM_API_KEY，已关闭 LLM 图谱抽取',
      );
      return null;
    }

    return new ChatOpenAI({
      apiKey: this.kgConfig.llm.apiKey,
      model: this.kgConfig.llm.model,
      maxRetries: 0,
      timeout: 15000,
      temperature: 0,
      configuration: {
        baseURL: this.kgConfig.llm.baseUrl,
      },
    });
  }

  private async appendLlmEntitiesAndRelations(args: {
    documentId: string;
    chunks: DocumentChunk[];
    addEntity: (
      name: string,
      entityType: string,
      source: string,
      blockId: string | null,
      chunkId: string | null,
      confidence?: number,
    ) => GraphEntity | null;
    relations: GraphRelation[];
  }) {
    if (!this.llmExtractor) return;

    const batchSize = Math.max(this.kgConfig.llm.chunkBatchSize, 1);
    const maxBatches = Math.max(this.kgConfig.llm.maxBatches, 1);
    const llmChunks = args.chunks
      .map((chunk) => ({
        chunkId: chunk.chunkId,
        text: chunk.content.slice(0, 1200),
      }))
      .filter((chunk) => chunk.text.trim());
    if (!llmChunks.length) return;

    const batches: (typeof llmChunks)[] = [];
    for (
      let i = 0;
      i < llmChunks.length && batches.length < maxBatches;
      i += batchSize
    ) {
      batches.push(llmChunks.slice(i, i + batchSize));
    }

    const deadline = Date.now() + 60000;
    for (const [batchIndex, batch] of batches.entries()) {
      if (Date.now() >= deadline) break;
      try {
        const payload =
          await invokeStructuredPrompt<GraphExtractionStructuredOutput>(
            this.llmExtractor,
            GRAPH_EXTRACTION_PROMPT,
            GRAPH_EXTRACTION_SCHEMA,
            'knowledge_graph_extraction',
            { payload: JSON.stringify({ batchIndex, chunks: batch }) },
            {
              signal: AbortSignal.timeout(
                Math.max(1, Math.min(15000, deadline - Date.now())),
              ),
            },
          );
        if (!payload) continue;

        this.appendLlmPayload(payload, args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `LLM 图谱抽取失败，已保留规则抽取结果：batch=${batchIndex}, ${message}`,
        );
        break; // 模型不可用时停止后续批次，及时写入规则与文档结构图谱。
      }
    }
  }

  private appendLlmPayload(
    payload: Record<string, unknown>,
    args: {
      documentId: string;
      addEntity: (
        name: string,
        entityType: string,
        source: string,
        blockId: string | null,
        chunkId: string | null,
        confidence?: number,
      ) => GraphEntity | null;
      relations: GraphRelation[];
    },
  ) {
    for (const item of Array.isArray(payload.entities)
      ? payload.entities
      : []) {
      if (!item || typeof item !== 'object') continue;
      const entity = item as Record<string, unknown>;
      args.addEntity(
        String(entity.name ?? ''),
        String(entity.type ?? 'entity'),
        'llm',
        null,
        typeof entity.chunkId === 'string' ? entity.chunkId : null,
        this.normalizeConfidence(entity.confidence, 0.7),
      );
    }

    for (const item of Array.isArray(payload.relations)
      ? payload.relations
      : []) {
      if (!item || typeof item !== 'object') continue;
      const relation = item as Record<string, unknown>;
      const confidence = this.normalizeConfidence(relation.confidence, 0.65);
      const chunkId =
        typeof relation.chunkId === 'string' ? relation.chunkId : null;
      const source = args.addEntity(
        String(relation.source ?? ''),
        'entity',
        'llm',
        null,
        chunkId,
        confidence,
      );
      const target = args.addEntity(
        String(relation.target ?? ''),
        'entity',
        'llm',
        null,
        chunkId,
        confidence,
      );
      if (!source || !target || source.id === target.id) continue;

      const evidenceText =
        typeof relation.evidenceText === 'string'
          ? relation.evidenceText
          : null;
      const relationType = String(relation.type ?? 'related_to');
      args.relations.push({
        id: this.relationId(
          args.documentId,
          source.id,
          target.id,
          relationType,
          evidenceText ?? '',
        ),
        documentId: args.documentId,
        sourceEntityId: source.id,
        targetEntityId: target.id,
        relationType,
        source: 'llm',
        confidence,
        evidenceText,
        evidenceStartOffset: null,
        evidenceEndOffset: null,
        blockId: null,
        chunkId,
      });
    }
  }

  private normalizeConfidence(value: unknown, fallback: number) {
    const numberValue = Number(value);
    if (!Number.isFinite(numberValue)) return fallback;
    return Math.min(Math.max(numberValue, 0), 1);
  }

  private async hasDocumentGraph(
    documentId: string,
    buildFingerprint: string,
    expected: { chunkCount: number; blockCount: number; assetCount: number },
  ) {
    const counts = await this.neo4j.executeRead(async (tx) => {
      const result = await tx.run(
        `
        MATCH (d:Document {id: $documentId, buildFingerprint: $buildFingerprint})
        OPTIONAL MATCH (c:Chunk {documentId: $documentId, buildFingerprint: $buildFingerprint})
        OPTIONAL MATCH (b:Block {documentId: $documentId})
        OPTIONAL MATCH (a:Asset {documentId: $documentId})
        RETURN count(DISTINCT d) AS documents,
               count(DISTINCT c) AS chunks,
               count(DISTINCT b) AS blocks,
               count(DISTINCT a) AS assets
        `,
        { documentId, buildFingerprint },
      );
      const row = result.records[0];
      return {
        documents: this.neo4jIntegerToNumber(row?.get('documents')),
        chunks: this.neo4jIntegerToNumber(row?.get('chunks')),
        blocks: this.neo4jIntegerToNumber(row?.get('blocks')),
        assets: this.neo4jIntegerToNumber(row?.get('assets')),
      };
    });

    if (!counts?.documents) return false;
    if (expected.chunkCount > 0 && counts.chunks < expected.chunkCount) {
      return false;
    }
    if (expected.blockCount > 0 && counts.blocks < expected.blockCount) {
      return false;
    }
    if (expected.assetCount > 0 && counts.assets < expected.assetCount) {
      return false;
    }
    return true;
  }

  private neo4jIntegerToNumber(value: unknown) {
    if (value && typeof value === 'object' && 'toNumber' in value) {
      const maybeInteger = value as { toNumber?: () => number };
      if (typeof maybeInteger.toNumber === 'function') {
        return maybeInteger.toNumber();
      }
    }
    return Number(value ?? 0);
  }

  private extractTableRows(tableHtml: string): string[][] {
    return [...tableHtml.matchAll(/<tr[\s\S]*?<\/tr>/gi)]
      .map((rowMatch) =>
        [...rowMatch[0].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)]
          .map((cellMatch) => this.stripHtml(cellMatch[1]))
          .filter(Boolean),
      )
      .filter((row) => row.length > 0);
  }

  private stripHtml(value: string): string {
    return value
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private normalizeEntityName(value: string): string | null {
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (normalized.length < 2 || normalized.length > 120) return null;

    return normalized;
  }

  private canonicalEntityKey(entityType: string, name: string) {
    return `${entityType}:${name.toLowerCase()}`;
  }

  /**
   * KG 的缓存必须同时依赖文档内容和抽取策略。否则从规则抽取切换到
   * LLM 抽取时，会被旧的成功构建错误跳过，留下只有文档节点的图谱。
   */
  private kgBuildFingerprint(documentFingerprint: string) {
    return this.hash(
      JSON.stringify({
        documentFingerprint,
        extractionVersion: 2,
        llmExtractionEnabled: this.kgConfig.llm.extractionEnabled,
        llmModel: this.kgConfig.llm.extractionEnabled
          ? this.kgConfig.llm.model
          : null,
      }),
    );
  }

  private normalizeParseBlocks(parseBlocks?: unknown[] | null): ParsedBlock[] {
    if (!Array.isArray(parseBlocks)) return [];

    return parseBlocks.filter((block): block is ParsedBlock =>
      Boolean(block && typeof block === 'object'),
    );
  }

  private normalizeParseAssets(parseAssets?: unknown[] | null): ParsedAsset[] {
    if (!Array.isArray(parseAssets)) return [];

    return parseAssets.filter((asset): asset is ParsedAsset =>
      Boolean(asset && typeof asset === 'object'),
    );
  }

  private expectedAssetCount(doc: {
    id: string;
    parseBlocks?: unknown[] | null;
    parseAssets?: unknown[] | null;
  }) {
    const blocks = this.buildBlocks(
      doc.id,
      this.normalizeParseBlocks(doc.parseBlocks),
    );

    return this.buildAssets(
      doc.id,
      this.normalizeParseAssets(doc.parseAssets),
      blocks,
    ).length;
  }

  private buildPages(
    documentId: string,
    blocks: ParsedBlock[],
    chunks: DocumentChunk[],
  ): GraphPage[] {
    const pages = new Map<number, GraphPage>();
    const addPage = (pageIndex?: number | null, pageNumber?: number | null) => {
      if (pageIndex == null && pageNumber == null) return;
      const normalizedIndex = pageIndex ?? Math.max((pageNumber ?? 1) - 1, 0);
      const normalizedNumber = pageNumber ?? normalizedIndex + 1;

      pages.set(normalizedIndex, {
        id: this.pageId(documentId, normalizedIndex),
        documentId,
        pageIndex: normalizedIndex,
        pageNumber: normalizedNumber,
      });
    };

    for (const block of blocks) {
      addPage(block.pageIndex, block.pageNumber);
    }
    for (const chunk of chunks) {
      addPage(chunk.pageIndex, chunk.pageNumber);
    }

    return [...pages.values()].sort((a, b) => a.pageIndex - b.pageIndex);
  }

  private buildBlocks(documentId: string, blocks: ParsedBlock[]): GraphBlock[] {
    return blocks.map((block, index) => {
      const content =
        block.content ?? block.tableHtml ?? block.assetPath ?? null;
      const pageId =
        block.pageIndex != null
          ? this.pageId(documentId, block.pageIndex)
          : null;

      return {
        id: this.blockId(documentId, index),
        documentId,
        pageId,
        blockIndex: index,
        type: block.type ?? 'unknown',
        layoutType: block.layoutType ?? block.type ?? null,
        content,
        tableHtml: block.tableHtml ?? null,
        assetPath: block.assetPath ?? null,
        textLevel: block.textLevel ?? null,
        pageIndex: block.pageIndex ?? null,
        pageNumber: block.pageNumber ?? null,
        bbox: block.bbox ?? null,
        contentHash: content ? this.hash(content) : null,
      };
    });
  }

  private buildAssets(
    documentId: string,
    assets: ParsedAsset[],
    blocks: GraphBlock[],
  ): GraphAsset[] {
    const byKey = new Map<string, GraphAsset>();
    const putAsset = (
      asset: ParsedAsset,
      index: number,
      sourceBlock?: GraphBlock | null,
    ) => {
      const pageIndex =
        asset.pageNumber != null
          ? Math.max(asset.pageNumber - 1, 0)
          : (sourceBlock?.pageIndex ?? null);
      const block = sourceBlock ?? this.findBlockForAsset(asset, blocks);
      const key = asset.path ?? asset.url ?? `${asset.type}:${index}`;

      const next: GraphAsset = {
        id: this.assetId(documentId, key),
        documentId,
        blockId: block?.id ?? null,
        pageId: pageIndex != null ? this.pageId(documentId, pageIndex) : null,
        type: asset.type ?? 'file',
        path: asset.path ?? null,
        url: asset.url ?? null,
        pageNumber: asset.pageNumber ?? null,
        pageIndex,
        contentType: asset.contentType ?? null,
        source: asset.url ? 'uploaded' : 'parser',
      };
      const existing = byKey.get(key);

      byKey.set(
        key,
        existing
          ? {
              ...next,
              blockId: existing.blockId ?? next.blockId,
              pageId: existing.pageId ?? next.pageId,
              url: existing.url ?? next.url,
              contentType: existing.contentType ?? next.contentType,
              source:
                existing.source === 'uploaded' || next.source === 'uploaded'
                  ? 'uploaded'
                  : 'parser',
            }
          : next,
      );
    };

    assets.forEach((asset, index) => putAsset(asset, index));
    blocks
      .filter(
        (block) =>
          Boolean(block.assetPath) ||
          ['image', 'formula', 'table'].includes(block.type),
      )
      .forEach((block, index) => {
        putAsset(
          {
            type: this.assetTypeFromBlock(block.type),
            path: block.assetPath ?? undefined,
            pageNumber: block.pageNumber,
          },
          assets.length + index,
          block,
        );
      });

    return [...byKey.values()];
  }

  private assetTypeFromBlock(type: string): ParsedAsset['type'] {
    if (type === 'image' || type === 'table' || type === 'formula') {
      return type;
    }

    return 'file';
  }

  private findBlockForAsset(
    asset: ParsedAsset,
    blocks: GraphBlock[],
  ): GraphBlock | null {
    const assetPath = asset.path ?? null;
    if (!assetPath) return null;

    return (
      blocks.find((block) => block.assetPath === assetPath) ??
      blocks.find((block) => block.content === assetPath) ??
      null
    );
  }

  private findBlockIdsForChunk(
    chunk: DocumentChunk,
    blocks: GraphBlock[],
  ): string[] {
    const candidates = blocks.filter((block) => {
      if (chunk.pageIndex != null && block.pageIndex !== chunk.pageIndex) {
        return false;
      }
      if (
        chunk.layoutType &&
        block.layoutType &&
        block.layoutType !== chunk.layoutType
      ) {
        return false;
      }

      return true;
    });

    const normalizedChunk = this.normalizeText(chunk.content);
    const matched = candidates.filter((block) => {
      const source = block.tableHtml ?? block.content ?? block.assetPath ?? '';
      const normalizedBlock = this.normalizeText(source);
      if (!normalizedBlock || !normalizedChunk) return false;

      const sample = normalizedBlock.slice(
        0,
        Math.min(80, normalizedBlock.length),
      );
      return normalizedChunk.includes(sample);
    });

    if (matched.length) return matched.map((block) => block.id);

    return candidates.slice(0, 1).map((block) => block.id);
  }

  private normalizeText(value: string) {
    return value.replace(/\s+/g, ' ').trim();
  }

  private buildSections(
    documentId: string,
    chunks: Array<{ heading?: string | null; headingPath?: string | null }>,
  ) {
    const seen = new Map<string, string | null>();

    for (const chunk of chunks) {
      if (!chunk.headingPath) continue;
      seen.set(chunk.headingPath, chunk.heading ?? null);
    }

    return [...seen.entries()].map(([headingPath, heading]) => ({
      id: this.sectionId(documentId, headingPath),
      documentId,
      headingPath,
      heading,
      level: headingPath.split(' > ').length,
    }));
  }

  private sectionId(documentId: string, headingPath: string) {
    return createHash('sha256')
      .update(`${documentId}:${headingPath}`)
      .digest('hex')
      .slice(0, 32);
  }

  private pageId(documentId: string, pageIndex: number) {
    return this.hash(`${documentId}:page:${pageIndex}`).slice(0, 32);
  }

  private blockId(documentId: string, blockIndex: number) {
    return this.hash(`${documentId}:block:${blockIndex}`).slice(0, 32);
  }

  private assetId(documentId: string, assetKey: string) {
    return this.hash(`${documentId}:asset:${assetKey}`).slice(0, 32);
  }

  private entityId(documentId: string, entityType: string, name: string) {
    return this.hash(`${documentId}:entity:${entityType}:${name}`).slice(0, 32);
  }

  private relationId(
    documentId: string,
    sourceEntityId: string,
    targetEntityId: string,
    relationType: string,
    evidenceText: string,
  ) {
    return this.hash(
      `${documentId}:relation:${sourceEntityId}:${targetEntityId}:${relationType}:${evidenceText}`,
    ).slice(0, 32);
  }

  private hash(value: string) {
    return createHash('sha256').update(value).digest('hex');
  }

  private toIsoDate(value?: Date | string | null): string | null {
    if (value == null) return null;
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
}

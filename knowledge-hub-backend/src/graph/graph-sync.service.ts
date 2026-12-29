import type { EntityManager } from 'typeorm';
import { DocumentStatus } from '../document/entities/document.entity';
import { period } from './graph-analysis';
import type { ManagedTransaction } from 'neo4j-driver';
type ExtractionReport = {
  batches: number;
  completed: number;
  failed: number;
  reason: string;
  modelEntities: number;
  modelRelations: number;
};
import { profileFacts } from './profile-facts';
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
  chunkIds: string[];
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
          await this.buildStatusService.withKgDocumentLock(documentId, async (manager) => {
            const current = await this.documentBuildService.loadDocumentById(documentId, manager);
            if (current?.status === DocumentStatus.Published) return;
            await this.deleteDocumentGraph(documentId, pipelineRunId, retryCount, true, manager);
          });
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
        // Load the source only after obtaining the cross-process lock. An
        // older delivery cannot overwrite a newer graph with a stale snapshot.
        await this.buildStatusService.withKgDocumentLock(documentId, (manager) =>
          this.syncDocumentGraph(documentId, manager, pipelineRunId, retryCount),
        );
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
    manager?: EntityManager,
  ) {
    const statusId = recordStatus
      ? await this.buildStatusService.start({
          documentId,
          target: 'kg',
          action: 'delete',
          pipelineRunId,
          buildId: randomUUID(),
        }, manager)
      : null;

    try {
      await this.deleteDocumentGraphNodes(documentId);
      if (statusId) {
        await this.buildStatusService.markSuccess({ id: statusId, retryCount }, manager);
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
    await this.neo4j.executeWrite((tx) => this.clearGraph(tx, documentId));
    this.logger.log(`Neo4j 文档图谱已删除：documentId=${documentId}`);
  }

  private async clearGraph(tx: ManagedTransaction, documentId: string) {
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
  }

  private async syncDocumentGraph(
    documentId: string,
    manager: EntityManager,
    pipelineRunId?: string,
    retryCount = 0,
  ) {
    const sourceDoc =
      await this.documentBuildService.loadDocumentById(documentId, manager);
    if (!sourceDoc || sourceDoc.status !== DocumentStatus.Published) {
      this.logger.warn(`KG 同步跳过，文档不存在或未发布：documentId=${documentId}`);
      const statusId = await this.buildStatusService.start({
        documentId,
        target: 'kg',
        pipelineRunId,
        buildId: randomUUID(),
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '文档不存在、已删除或未发布',
      }, manager);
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
        'index',
        manager,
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
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '相同 fingerprint 已成功构建',
      }, manager);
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
      }, manager);
      await this.buildStatusService.markSkipped({
        id: statusId,
        retryCount,
        errorMessage: '构建产物为空',
      }, manager);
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
    }, manager);

    let entities: GraphEntity[] = [];
    let relations: GraphRelation[] = [];
    try {
      let extractionComplete: boolean;
      let report: ExtractionReport;
      ({ entities, relations, extractionComplete, report } =
        await this.extractEntitiesAndRelations(doc.id, blocks, chunks));
      const written = await this.neo4j.executeWrite(async (tx) => {
        await this.clearGraph(tx, doc.id);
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
            d.extractionReport = $report,
            d.extractionComplete = $extractionComplete,
            d.parserProvider = $parserProvider,
            d.updatedAt = datetime()
        `,
          {
            id: doc.id,
            extractionComplete,
            report: JSON.stringify(report),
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
              c.workbookTableStart = $workbookTableStart,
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
              workbookTableStart: chunk.workbookTableStart ?? null,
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

        await this.writeFacts(tx, entities, relations);
        return true;
      });
      if (!written) throw new Error('图谱未写入，Neo4j 连接中断');

      await this.buildStatusService.markSuccess({
        id: statusId,
        chunkCount: chunks.length,
        blockCount: blocks.length,
        retryCount,
      }, manager);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await this.buildStatusService.markFailed({
        id: statusId,
        chunkCount: chunks.length,
        blockCount: blocks.length,
        retryCount,
        errorMessage: message,
      }, manager);
      throw error;
    }

    this.logger.log(
      `Neo4j 文档图谱同步完成：documentId=${doc.id}, contentVersion=${contentVersion ?? 'n/a'}, buildId=${buildId}, pages=${pages.length}, blocks=${blocks.length}, assets=${assets.length}, sections=${sections.length}, chunks=${chunks.length}, entities=${entities.length}, relations=${relations.length}`,
    );
  }

  /** 仅本地、增量补齐没有模型结果的存量图谱。 */
  async supplementLocal(tx: ManagedTransaction) {
    if (this.kgConfig.llm.extractionEnabled || this.llmExtractor)
      throw new Error('仅允许本地规则模式');
    const rows =
      await tx.run(`MATCH (d:Document) WHERE d.status=1 AND d.extractionReport IS NULL
    AND NOT EXISTS { MATCH (:Entity {documentId:d.id,source:'llm'}) }
    MATCH (c:Chunk {documentId:d.id}) WITH d,c ORDER BY c.chunkIndex
    RETURN d.id AS id,collect({chunkId:c.id,content:c.content,heading:c.heading}) AS chunks`);
    let count = 0;
    for (const row of rows.records) {
      const id = String(row.get('id'));
      const data = await this.extractEntitiesAndRelations(
        id,
        [],
        row.get('chunks') as DocumentChunk[],
      );
      await this.writeFacts(tx, data.entities, data.relations);
      await tx.run(
        'MATCH (d:Document {id:$id}) SET d.extractionReport=$report,d.extractionComplete=false',
        { id, report: JSON.stringify(data.report) },
      );
      count++;
    }
    return count;
  }
  private async writeFacts(
    tx: ManagedTransaction,
    entities: GraphEntity[],
    relations: GraphRelation[],
  ) {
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
          WITH e
          OPTIONAL MATCH (edit:GraphEdit {key:$id})
          SET e.name=coalesce(edit.name,e.name), e.identityKey=edit.identityKey
          WITH e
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
          UNWIND $chunkIds AS cid
          MATCH (c:Chunk {id: cid, documentId: $documentId})
          MERGE (e)-[:MENTIONED_IN]->(c)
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
          WITH s,t,r
          OPTIONAL MATCH (edit:GraphEdit {key:$id})
          SET r.startYear=$startYear,r.endYear=$endYear,r.review=edit.status,r.relationType=coalesce(edit.kind,r.relationType)
          FOREACH (_ IN CASE WHEN r.review='rejected' THEN [] ELSE [1] END | MERGE (s)-[:RELATES {type: r.relationType}]->(t))
          MERGE (s)-[:HAS_RELATION]->(r)
          MERGE (r)-[:TO]->(t)
          WITH r
          OPTIONAL MATCH (b:Block {id: $blockId})
          FOREACH (_ IN CASE WHEN b IS NULL THEN [] ELSE [1] END |
            MERGE (r)-[:EVIDENCED_BY]->(b)
          )
          WITH r
          OPTIONAL MATCH (c:Chunk {id: $chunkId, documentId: $documentId})
          FOREACH (_ IN CASE WHEN c IS NULL THEN [] ELSE [1] END |
            MERGE (r)-[:EVIDENCED_BY]->(c)
          )
          `,
        {
          ...relation,
          startYear: period(relation.evidenceText ?? '').start ?? null,
          endYear: period(relation.evidenceText ?? '').end ?? null,
        },
      );
    }
  }

  private async extractEntitiesAndRelations(
    documentId: string,
    blocks: GraphBlock[],
    chunks: DocumentChunk[],
  ): Promise<{
    entities: GraphEntity[];
    relations: GraphRelation[];
    extractionComplete: boolean;
    report: ExtractionReport;
  }> {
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
      if (existing) {
        if (chunkId && !existing.chunkIds.includes(chunkId))
          existing.chunkIds.push(chunkId);
        return existing;
      }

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
        chunkIds: chunkId ? [chunkId] : [],
      };
      entityByKey.set(key, entity);

      return entity;
    };

    for (const chunk of chunks) {
      for (const fact of profileFacts(chunk.content)) {
        const from = addEntity(
          fact.left,
          fact.leftType,
          'rule',
          null,
          chunk.chunkId,
        );
        const to = addEntity(
          fact.right,
          fact.rightType,
          'rule',
          null,
          chunk.chunkId,
        );
        if (!from || !to || from.id === to.id) continue;
        const start = chunk.content.indexOf(fact.quote);
        const evidenceText =
          fact.kind === '求职意向'
            ? fact.quote.replace(/(?:电话|手机)[：:][^\n]*/u, '…')
            : fact.quote;
        relations.push({
          id: this.relationId(
            documentId,
            from.id,
            to.id,
            fact.kind,
            evidenceText,
          ),
          sourceEntityId: from.id,
          targetEntityId: to.id,
          documentId,
          relationType: fact.kind,
          source: 'rule',
          confidence: 0.9,
          evidenceText,
          evidenceStartOffset: start,
          evidenceEndOffset: start + fact.quote.length,
          blockId: null,
          chunkId: chunk.chunkId,
        });
      }
      // 仅识别明确陈述和结构化字段，避免把同页出现或问句当成关系。
      for (const raw of chunk.content.split(/[。；\n]/u)) {
        const line = raw.trim();
        const field = line.match(
          /^(姓名|部门|公司|项目名称|负责人|所属部门)[：:]\s*([\p{L}0-9._-]{2,40})$/u,
        );
        if (field) {
          const types: Record<string, string> = {
            姓名: 'person',
            负责人: 'person',
            部门: 'department',
            所属部门: 'department',
            公司: 'organization',
            项目名称: 'project',
          };
          addEntity(field[2], types[field[1]], 'rule', null, chunk.chunkId);
        }
        const fact = period(line).start
          ? null
          : line.match(
              /^([\p{L}0-9._-]{2,20})(任职于|隶属于|依赖于)([\p{L}0-9._-]{2,36})$/u,
            );
        const pair =
          line.match(
            /^([\p{Script=Han}]{2,4})(?:和|与)([\p{Script=Han}]{2,4})是同事$/u,
          ) ??
          line.match(
            /^([\p{Script=Han}]{2,4})的同事是([\p{Script=Han}]{2,4})$/u,
          );
        if (
          (!pair && !fact) ||
          /不是|是否|如果|假设|可能|据说|吗$|谁$|我们|他们|不$|并非|曾经|不再|例如|什么|哪个|哪里|尚未|没有/.test(
            line,
          )
        )
          continue;
        if (fact && /不$|未$|非$|曾$|将$|或$/.test(fact[1])) continue;
        const [left, right, kind, leftType, rightType] = pair
          ? [pair[1], pair[2], '同事', 'person', 'person']
          : [
              fact![1],
              fact![3],
              fact![2],
              fact![2] === '任职于' ? 'person' : 'entity',
              fact![2] === '任职于' ? 'organization' : 'entity',
            ];
        const from = addEntity(left, leftType, 'rule', null, chunk.chunkId);
        const to = addEntity(right, rightType, 'rule', null, chunk.chunkId);
        if (!from || !to || from.id === to.id) continue;
        const start = chunk.content.indexOf(line);
        relations.push({
          id: this.relationId(documentId, from.id, to.id, kind, line),
          sourceEntityId: from.id,
          targetEntityId: to.id,
          documentId,
          relationType: kind,
          source: 'rule',
          confidence: 0.9,
          evidenceText: line,
          evidenceStartOffset: start,
          evidenceEndOffset: start + line.length,
          blockId: null,
          chunkId: chunk.chunkId,
        });
      }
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

    const report: ExtractionReport = {
      batches: 0,
      completed: 0,
      failed: 0,
      reason: '',
      modelEntities: 0,
      modelRelations: 0,
    };
    const extractionComplete = await this.appendLlmEntitiesAndRelations({
      report,
      documentId,
      chunks,
      addEntity,
      relations,
    });

    const distinct = new Map(
      relations.map((r) => [JSON.stringify([r.id, r.chunkId, r.blockId]), r]),
    );
    return {
      entities: [...entityByKey.values()],
      relations: [...distinct.values()],
      extractionComplete,
      report,
    };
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
    report?: ExtractionReport;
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
    const report = args.report ?? {
      batches: 0,
      completed: 0,
      failed: 0,
      reason: '',
      modelEntities: 0,
      modelRelations: 0,
    };
    if (!this.llmExtractor) {
      report.reason = this.kgConfig.llm.extractionEnabled
        ? '未配置图谱模型密钥'
        : '仅规则抽取';
      return !this.kgConfig.llm.extractionEnabled;
    }

    const batchSize = Math.max(this.kgConfig.llm.chunkBatchSize, 1);
    const maxBatches = Math.max(this.kgConfig.llm.maxBatches, 1);
    const llmChunks = args.chunks
      .map((chunk) => ({
        chunkId: chunk.chunkId,
        text: chunk.content.slice(0, 1200),
      }))
      .filter((chunk) => chunk.text.trim());
    if (!llmChunks.length) return true;

    const batches: (typeof llmChunks)[] = [];
    for (
      let i = 0;
      i < llmChunks.length && batches.length < maxBatches;
      i += batchSize
    ) {
      batches.push(llmChunks.slice(i, i + batchSize));
    }

    report.batches = Math.ceil(llmChunks.length / batchSize);
    const deadline = Date.now() + 60000;
    for (const [batchIndex, batch] of batches.entries()) {
      if (Date.now() >= deadline) {
        report.reason = '总时间预算耗尽';
        return false;
      }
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
        if (
          !payload ||
          !Array.isArray(payload.entities) ||
          !Array.isArray(payload.relations)
        )
          throw new Error('invalid structure');
        const before = args.relations.length;

        this.appendLlmPayload(payload, args, batch);
        report.modelEntities += payload.entities.filter(
          (e) => e?.name && batch.some((c) => c.text.includes(e.name)),
        ).length;
        report.modelRelations += args.relations.length - before;
        report.completed++;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        report.failed = batchIndex + 1;
        report.reason = /429|quota/i.test(message)
          ? '限流或额度不足'
          : /401|403/.test(message)
            ? '鉴权失败'
            : /timeout|timed out|abort/i.test(message)
              ? '模型超时'
              : /structure|json|parse/i.test(message)
                ? '结构化输出无效'
                : '模型调用异常';
        this.logger.warn(
          `LLM 图谱抽取失败，已保留规则抽取结果：batch=${report.failed}, ${report.reason}`,
        );
        return false; // 模型不可用时停止后续批次，及时写入规则与文档结构图谱。
      }
    }
    if (report.completed < report.batches) {
      report.reason = '达到批次上限';
      return false;
    }
    if (!report.modelEntities && !report.modelRelations) {
      report.reason = '没有通过原文校验的模型结果';
      return false;
    }
    return true;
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
    batch: Array<{ chunkId: string; text: string }>,
  ) {
    const types = new Map<string, string>();
    for (const item of Array.isArray(payload.entities)
      ? payload.entities
      : []) {
      if (!item || typeof item !== 'object') continue;
      const entity = item as Record<string, unknown>;
      const name = String(entity.name ?? '').trim();
      const type = String(entity.type ?? 'entity').trim() || 'entity';
      if (!name) continue;
      for (const chunk of batch) {
        if (!chunk.text.includes(name)) continue;
        types.set(name, type);
        args.addEntity(
          name,
          type,
          'llm',
          null,
          chunk.chunkId,
          this.normalizeConfidence(entity.confidence, 0.7),
        );
      }
    }

    for (const item of Array.isArray(payload.relations)
      ? payload.relations
      : []) {
      if (!item || typeof item !== 'object') continue;
      const relation = item as Record<string, unknown>;
      const confidence = this.normalizeConfidence(relation.confidence, 0.65);
      const left = String(relation.source ?? '').trim();
      const right = String(relation.target ?? '').trim();
      const evidenceText = String(relation.evidenceText ?? '').trim();
      if (
        !left ||
        !right ||
        !evidenceText.includes(left) ||
        !evidenceText.includes(right)
      )
        continue;
      const matches = batch.filter((c) => c.text.includes(evidenceText));
      const chunk =
        matches.find((c) => c.chunkId === relation.chunkId) ??
        (matches.length === 1 ? matches[0] : undefined);
      if (!chunk) continue;
      const chunkId = chunk.chunkId;
      const start = chunk.text.indexOf(evidenceText);
      const relationType = String(relation.type ?? '').trim();
      if (
        !relationType ||
        (relationType === '同事' &&
          (!evidenceText.includes('同事') ||
            /不是|并非|是否|[?？]/.test(evidenceText)))
      )
        continue;
      const source = args.addEntity(
        left,
        types.get(left) ?? 'entity',
        'llm',
        null,
        chunkId,
        confidence,
      );
      const target = args.addEntity(
        right,
        types.get(right) ?? 'entity',
        'llm',
        null,
        chunkId,
        confidence,
      );
      if (!source || !target || source.id === target.id) continue;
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
        evidenceStartOffset: start,
        evidenceEndOffset: start + evidenceText.length,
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
        MATCH (d:Document {id: $documentId, buildFingerprint: $buildFingerprint, extractionComplete: true})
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
        extractionVersion: 4,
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

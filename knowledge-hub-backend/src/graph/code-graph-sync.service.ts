import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import { CodeRelationEntity } from '../code/entities/code-relation.entity';
import { CodeRepositoryEntity } from '../code/entities/code-repository.entity';
import { CodeSymbolEntity } from '../code/entities/code-symbol.entity';
import { Neo4jService } from './neo4j.service';

/**
 * 将已完成静态解析的代码索引镜像到 Neo4j。
 *
 * 图谱中只存名称、路径、语言、行号和关系，不写入源码正文或 SSH 凭据；
 * 源码正文仍只留在 Postgres 代码索引，用于受控问答证据展示。
 */
@Injectable()
export class CodeGraphSyncService {
  private readonly logger = new Logger(CodeGraphSyncService.name);

  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly neo4j: Neo4jService,
  ) {}

  async syncRepository(repositoryId: string) {
    if (!this.neo4j.isEnabled || !(await this.neo4j.ensureConnected())) {
      this.logger.warn(
        `Neo4j 不可用，跳过代码图谱同步：repositoryId=${repositoryId}`,
      );
      return { skipped: true };
    }
    const repository = await this.em.findOne(CodeRepositoryEntity, {
      where: { id: repositoryId },
    });
    if (!repository) return { skipped: true };
    const [symbols, relations] = await Promise.all([
      this.em.find(CodeSymbolEntity, {
        where: { repositoryId },
        order: { relativePath: 'ASC', startLine: 'ASC' },
      }),
      this.em.find(CodeRelationEntity, { where: { repositoryId } }),
    ]);
    const files = [...new Set(symbols.map((symbol) => symbol.relativePath))];

    await this.neo4j.executeWrite(async (tx) => {
      await tx.run(
        `
        MATCH (n)
        WHERE (n:CodeRepository AND n.id = $repositoryId)
           OR n.repositoryId = $repositoryId
        DETACH DELETE n
        `,
        { repositoryId },
      );
      await tx.run(
        `
        MERGE (r:CodeRepository {id: $id})
        SET r.name = $name,
            r.createdBy = $createdBy,
            r.isPublic = $isPublic,
            r.reviewStatus = $reviewStatus,
            r.remoteUrl = $remoteUrl,
            r.branchName = $branchName,
            r.commitSha = $commitSha,
            r.sourceRevision = $sourceRevision,
            r.symbolCount = $symbolCount,
            r.fileCount = $fileCount,
            r.updatedAt = datetime()
        `,
        {
          id: repository.id,
          name: repository.name,
          createdBy: repository.createdBy ?? null,
          isPublic: repository.isPublic ?? false,
          reviewStatus: repository.reviewStatus ?? 'pending',
          remoteUrl: repository.remoteUrl ?? null,
          branchName: repository.branchName ?? null,
          commitSha: repository.commitSha ?? null,
          sourceRevision: repository.sourceRevision,
          symbolCount: symbols.length,
          fileCount: files.length,
        },
      );
      await tx.run(
        `
        UNWIND $files AS file
        MATCH (r:CodeRepository {id: $repositoryId})
        MERGE (f:CodeFile {id: file.id})
        SET f.repositoryId = $repositoryId,
            f.relativePath = file.relativePath,
            f.name = file.relativePath,
            f.updatedAt = datetime()
        MERGE (r)-[:CONTAINS_FILE]->(f)
        `,
        {
          repositoryId,
          files: files.map((relativePath) => ({
            id: this.fileNodeId(repositoryId, relativePath),
            relativePath,
          })),
        },
      );
      await tx.run(
        `
        UNWIND $symbols AS symbol
        MATCH (f:CodeFile {id: symbol.fileId})
        MERGE (s:CodeSymbol {id: symbol.id})
        SET s.repositoryId = $repositoryId,
            s.symbolId = symbol.symbolId,
            s.name = symbol.name,
            s.qualifiedName = symbol.qualifiedName,
            s.language = symbol.language,
            s.symbolKind = symbol.symbolKind,
            s.relativePath = symbol.relativePath,
            s.startLine = symbol.startLine,
            s.endLine = symbol.endLine,
            s.signature = symbol.signature,
            s.updatedAt = datetime()
        MERGE (f)-[:DECLARES]->(s)
        `,
        {
          repositoryId,
          symbols: symbols.map((symbol) => ({
            id: this.symbolNodeId(symbol.id),
            symbolId: symbol.id,
            fileId: this.fileNodeId(repositoryId, symbol.relativePath),
            name: symbol.name,
            qualifiedName: symbol.qualifiedName,
            language: symbol.language,
            symbolKind: symbol.symbolKind,
            relativePath: symbol.relativePath,
            startLine: symbol.startLine,
            endLine: symbol.endLine,
            signature: symbol.signature,
          })),
        },
      );
      await tx.run(
        `
        UNWIND $relations AS relation
        MATCH (from:CodeSymbol {id: relation.fromId})
        MATCH (to:CodeSymbol {id: relation.toId})
        MERGE (from)-[r:CALLS {id: relation.id}]->(to)
        SET r.repositoryId = $repositoryId,
            r.confidence = relation.confidence,
            r.relationType = relation.relationType
        `,
        {
          repositoryId,
          relations: relations.map((relation) => ({
            id: relation.id,
            fromId: this.symbolNodeId(relation.fromSymbolId),
            toId: this.symbolNodeId(relation.toSymbolId),
            confidence: relation.confidence,
            relationType: relation.relationType,
          })),
        },
      );
    });
    this.logger.log(
      `代码图谱同步完成：repositoryId=${repositoryId}, files=${files.length}, symbols=${symbols.length}, relations=${relations.length}`,
    );
    return {
      files: files.length,
      symbols: symbols.length,
      relations: relations.length,
    };
  }

  /** 为已导入的历史代码库补建图谱，不重新扫描源码。 */
  async syncAllRepositories() {
    const repositories = await this.em.find(CodeRepositoryEntity, {
      where: { status: 'ready' },
      order: { updatedAt: 'DESC' },
    });
    const results: Array<Record<string, unknown>> = [];
    for (const repository of repositories) {
      results.push({
        repositoryId: repository.id,
        ...(await this.syncRepository(repository.id)),
      });
    }
    return { repositories: results };
  }

  async deleteRepositoryGraph(repositoryId: string) {
    if (!this.neo4j.isEnabled || !(await this.neo4j.ensureConnected())) return;
    await this.neo4j.executeWrite(async (tx) => {
      await tx.run(
        `
        MATCH (n)
        WHERE (n:CodeRepository AND n.id = $repositoryId)
           OR n.repositoryId = $repositoryId
        DETACH DELETE n
        `,
        { repositoryId },
      );
    });
  }

  /** 代码库公开状态变更时只更新仓库节点属性，避免重新扫描整个代码库。 */
  async updateRepositoryVisibility(
    repositoryId: string,
    isPublic: boolean,
    createdBy?: string | null,
    reviewStatus?: string | null,
  ) {
    if (!this.neo4j.isEnabled || !(await this.neo4j.ensureConnected())) return;
    await this.neo4j.executeWrite(async (tx) => {
      await tx.run(
        `
        MATCH (r:CodeRepository {id: $repositoryId})
        SET r.isPublic = $isPublic,
            r.createdBy = $createdBy,
            r.reviewStatus = $reviewStatus,
            r.updatedAt = datetime()
        `,
        {
          repositoryId,
          isPublic,
          createdBy: createdBy ?? null,
          reviewStatus: reviewStatus ?? 'pending',
        },
      );
    });
  }

  private fileNodeId(repositoryId: string, relativePath: string) {
    return `code-file:${repositoryId}:${relativePath}`;
  }

  private symbolNodeId(symbolId: string) {
    return `code-symbol:${symbolId}`;
  }
}

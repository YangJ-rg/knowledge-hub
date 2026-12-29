import { analyze, factQuery, type Fact } from '../graph/graph-analysis';
import { Injectable, Logger } from '@nestjs/common';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In } from 'typeorm';
import { DocumentEntity } from '../document/entities/document.entity';
import { AuthorizationService } from '../rbac/authorization.service';
import neo4j from 'neo4j-driver';
import { Neo4jService } from '../graph/neo4j.service';
import {
  RetrievalCandidate,
  RetrievalUserContext,
} from './types/retrieval.types';

@Injectable()
export class GraphRetrieverService {
  private readonly logger = new Logger(GraphRetrieverService.name);

  constructor(
    private readonly neo4j: Neo4jService,
    @InjectEntityManager() private readonly em: EntityManager,
    private readonly authorization: AuthorizationService,
  ) {}

  /**
   * 图谱召回入口。
   *
   * 当前第一版策略：
   * 1. 从 query 中抽取关键词；
   * 2. 在 Neo4j Entity.name / normalizedName 上做实体命中；
   * 3. 通过 MENTIONED_IN 找实体直接出现过的 Chunk；
   * 4. 通过 HAS_RELATION / TO / EVIDENCED_BY 找关系证据 Chunk；
   * 5. 最终仍返回 Chunk 级候选，方便和 Hybrid 召回统一融合。
   */
  async retrieve(
    query: string,
    options: {
      topK: number;
      user?: RetrievalUserContext;
      documentIds?: string[];
    },
  ): Promise<RetrievalCandidate[]> {
    // Neo4j 关闭或不可用时直接返回空结果，主检索链路可继续依赖 Hybrid 召回。
    if (!this.neo4j.isEnabled || !(await this.neo4j.ensureConnected())) {
      return [];
    }

    const keywords = this.extractKeywords(query);
    if (!keywords.length) return [];

    const rows = await this.neo4j.executeRead(async (tx) => {
      const params = {
        keywords,
        query: query.toLowerCase(),
        /*
         * Neo4j 6 的 Bolt 参数会区分 Float / Integer。
         * LIMIT $limit 必须收到 Neo4j Integer；直接传 JS number 在部分版本里会被编码成 40.0，
         * 导致 22N03: Expected value to be of type INTEGER。
         */
        limit: neo4j.int(this.normalizeLimit(options.topK)),
        userId: options.user?.userId ?? null,
        teamIds: options.user?.teamIds ?? [],
        roleCodes: options.user?.roleCodes ?? [],
        isSystemAdmin: options.user?.isSystemAdmin ?? false,
        canSearch:
          options.user?.permissionCodes?.includes('document:module_view') ||
          options.user?.permissionCodes?.includes('document:search') ||
          options.user?.permissionCodes?.includes('document:read_all') ||
          false,
        legacyPermissionContext: options.user?.permissionCodes === undefined,
        documentIds: options.documentIds ?? [],
      };
      const paired = new Set<string>();
      if (
        (params.canSearch || params.legacyPermissionContext) &&
        /同事|共同|关系|关联|同时|共事|交集|联系|路径|隶属|任职/.test(query)
      ) {
        const matches = await tx.run(
          factQuery(`($isSystemAdmin = true
            OR coalesce(d.isPublic, false) = true
            OR coalesce(d.visibility, 'private') = 'public'
            OR ($userId IS NOT NULL AND (d.authorId = $userId OR $userId IN coalesce(d.allowedUserIds, [])))
            OR d.teamId IN $teamIds
            OR any(teamId IN coalesce(d.allowedTeamIds, []) WHERE teamId IN $teamIds)
            OR any(roleCode IN coalesce(d.allowedRoleCodes, []) WHERE roleCode IN $roleCodes)
          )`),
          params,
        );
        const links = matches.records
          .map((row) => row.get('fact') as Fact)
          .filter((f) => f?.chunk);
        const allowed = await this.authorizedDocuments(links.map((link) => link.doc), options.user);
        for (const path of analyze(links.filter((link) => allowed.has(link.doc)), query).paths)
          for (const edge of path.edges) if (edge.chunk) paired.add(edge.chunk);
      }
      const result = await tx.run(
        `
        /*
         * Entity 是图谱召回的入口。
         * 除 Entity.name / normalizedName 外，也尝试匹配 EntityAlias.name。
         * 如果当前库里还没有 EntityAlias 节点，这个 OPTIONAL MATCH 不会影响原有召回。
         */
        MATCH (e:Entity)
        OPTIONAL MATCH (e)-[:HAS_ALIAS]->(alias:EntityAlias)
        WITH e, collect(toLower(alias.name)) AS aliases
        WHERE any(keyword IN $keywords WHERE
          toLower(e.name) CONTAINS keyword OR
          toLower(e.normalizedName) CONTAINS keyword OR
          keyword CONTAINS toLower(e.name) OR
          keyword CONTAINS toLower(e.normalizedName) OR
          any(aliasName IN aliases WHERE aliasName CONTAINS keyword OR keyword CONTAINS aliasName)
        )
        WITH e,
             CASE
               WHEN any(keyword IN $keywords WHERE toLower(e.name) = keyword OR toLower(e.normalizedName) = keyword) THEN 3.0
               WHEN any(keyword IN $keywords WHERE any(aliasName IN aliases WHERE aliasName = keyword)) THEN 2.5
               WHEN any(keyword IN $keywords WHERE keyword CONTAINS toLower(e.name) OR keyword CONTAINS toLower(e.normalizedName)) THEN 2.0
               ELSE 1.0
             END AS entityMatchScore
        /*
         * 三条证据路径：
         * - Entity -> Chunk：实体在某个 chunk 中直接出现；
         * - Entity -> Relation -> Chunk：实体作为关系起点；
         * - Relation -> Entity -> Chunk：实体作为关系终点，补齐反向关系召回。
         */
        CALL {
          WITH e
          MATCH (e)-[:MENTIONED_IN]->(chunk:Chunk)
          RETURN chunk, null AS target, null AS relationType, 1.0 AS pathScore
          UNION ALL
          WITH e
          MATCH (e)-[:HAS_RELATION]->(r:Relation)-[:TO]->(target:Entity)
          MATCH (r)-[:EVIDENCED_BY]->(chunk:Chunk)
          WHERE coalesce(r.review,'pending') <> 'rejected' AND chunk.documentId = r.documentId AND e.documentId = r.documentId AND target.documentId = r.documentId
          RETURN chunk, target, r.relationType AS relationType, coalesce(r.confidence, 0.75) AS pathScore
          UNION ALL
          WITH e
          MATCH (target:Entity)-[:HAS_RELATION]->(r:Relation)-[:TO]->(e)
          MATCH (r)-[:EVIDENCED_BY]->(chunk:Chunk)
          WHERE coalesce(r.review,'pending') <> 'rejected' AND chunk.documentId = r.documentId AND e.documentId = r.documentId AND target.documentId = r.documentId
          RETURN chunk, target, r.relationType AS relationType, coalesce(r.confidence, 0.75) AS pathScore
        }
        WITH e, target, relationType, chunk, entityMatchScore, pathScore
        WHERE e.documentId = chunk.documentId
        /*
         * 只返回已发布且当前用户可见的图谱证据。
         */
        MATCH (d:Document {id: chunk.documentId})
        WHERE d.status = 1
          AND (
            ($canSearch = true)
            OR ($legacyPermissionContext = true)
          )
          AND (
            $isSystemAdmin = true
            OR coalesce(d.isPublic, false) = true
            OR coalesce(d.visibility, 'private') = 'public'
            OR ($userId IS NOT NULL AND (d.authorId = $userId OR $userId IN coalesce(d.allowedUserIds, [])))
            OR d.teamId IN $teamIds
            OR any(teamId IN coalesce(d.allowedTeamIds, []) WHERE teamId IN $teamIds)
            OR any(roleCode IN coalesce(d.allowedRoleCodes, []) WHERE roleCode IN $roleCodes)
          )
          AND (size($documentIds) = 0 OR chunk.documentId IN $documentIds)
        WITH e,
             target,
             relationType,
             chunk,
             (entityMatchScore + pathScore + coalesce(e.confidence, 0.0)
              + CASE WHEN chunk.id IN $paired THEN 2.0 ELSE 0.0 END
              + CASE WHEN target IS NOT NULL AND $query CONTAINS toLower(target.name)
                     AND $query CONTAINS toLower(e.name) THEN 3.0 ELSE 0.0 END
              + CASE WHEN size(relationType) >= 2 AND $query CONTAINS toLower(relationType)
                     THEN 1.0 ELSE 0.0 END) AS graphScore
        // 同一片段的多条命中路径只保留最高分，避免挤占候选名额。
        ORDER BY graphScore DESC, e.id, target.id, relationType
        WITH chunk, head(collect({name:e.name, rel:relationType, score:graphScore})) AS best
        WITH chunk, best, best.score AS graphScore
        RETURN
          chunk.id AS chunkId,
          chunk.documentId AS documentId,
          chunk.documentTitle AS documentTitle,
          chunk.content AS content,
          chunk.headingPath AS headingPath,
          chunk.pageNumber AS pageNumber,
          chunk.pageIndex AS pageIndex,
          chunk.bbox AS bbox,
          chunk.layoutType AS layoutType,
          chunk.workbookTableStart AS workbookTableStart,
          chunk.buildFingerprint AS buildFingerprint,
          chunk.contentHash AS contentHash,
          chunk.parentChunkId AS parentChunkId,
          best.name AS entityName,
          best.rel AS relationType,
          graphScore AS graphScore
        ORDER BY graphScore DESC, chunk.chunkIndex ASC
        LIMIT $limit
        `,
        { ...params, paired: [...paired] },
      );

      // Neo4j driver 返回值可能是 Integer 对象，这里统一转成普通 JS number/string。
      return result.records.map((record, index) => ({
        id: String(record.get('chunkId')),
        chunkId: String(record.get('chunkId')),
        documentId: String(record.get('documentId')),
        documentTitle: this.optionalString(record.get('documentTitle')),
        content: String(record.get('content') ?? ''),
        source: 'graph' as const,
        score: this.optionalNumber(record.get('graphScore')),
        rank: index + 1,
        pageNumber: this.optionalNumber(record.get('pageNumber')),
        pageIndex: this.optionalNumber(record.get('pageIndex')),
        bbox: Array.isArray(record.get('bbox')) ? record.get('bbox') : null,
        layoutType: this.optionalString(record.get('layoutType')),
        workbookTableStart: this.optionalNumber(record.get('workbookTableStart')),
        headingPath: this.optionalString(record.get('headingPath')),
        buildFingerprint: this.optionalString(record.get('buildFingerprint')),
        contentHash: this.optionalString(record.get('contentHash')),
        parentChunkId: this.optionalString(record.get('parentChunkId')),
        entityName: this.optionalString(record.get('entityName')),
        relationType: this.optionalString(record.get('relationType')),
      }));
    });

    if (!rows?.length) return [];
    const allowed = await this.authorizedDocuments(rows.map((row) => row.documentId), options.user);
    return rows.filter((row) => allowed.has(row.documentId));
  }

  private async authorizedDocuments(documentIds: string[], user?: RetrievalUserContext) {
    const ids = [...new Set(documentIds.filter(Boolean))];
    if (!ids.length) return new Set<string>();
    try {
      const context = await this.authorization.resolveRetrievalContext(user?.userId, user?.teamIds, true);
      const docs = await this.em.find(DocumentEntity, {
        where: { id: In(ids), deleted: false },
      });
      return new Set(docs
        .filter((doc) => this.authorization.canAccessDocument(doc, 'search', context))
        .map((doc) => doc.id));
    } catch {
      this.logger.warn('无法核验当前文档权限，已舍弃图谱证据');
      return new Set<string>();
    }
  }

  private extractKeywords(query: string) {
    /*
     * 简单关键词抽取：
     * - 中文连续 2 个以上字符；
     * - 英文/数字/下划线等连续 2 个以上字符；
     * - 去重并限制数量，避免 Cypher contains 条件过多。
     */
    const stopwords = new Set([
      '什么',
      '哪些',
      '如何',
      '怎么',
      '为什么',
      '有什么',
      '干什么',
      '做什么',
      '关系',
      '关联',
      '负责',
      '属于',
    ]);
    const tokens =
      this.normalizeQuery(query).match(
        /[\p{Script=Han}]{2,}|[a-z0-9_+-]{2,}/gu,
      ) ?? [];
    const keywords: string[] = [];

    for (const token of tokens) {
      if (stopwords.has(token)) continue;
      keywords.push(...this.expandAliases(token));
      if (/^[\p{Script=Han}]+$/u.test(token)) {
        keywords.push(...this.chineseNgrams(token, 2, 4));
        if (token.length <= 8) keywords.push(token);
        continue;
      }
      keywords.push(token);
    }

    return [...new Set(keywords.filter((keyword) => !stopwords.has(keyword)))]
      .filter((keyword) => keyword.length >= 2)
      .slice(0, 32);
  }

  private normalizeQuery(query: string) {
    return query
      .toLowerCase()
      .replace(/[，。！？、；：“”‘’（）()[\]{}<>《》]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private expandAliases(token: string) {
    const aliases = [token];
    const withoutPoliteSuffix = token.replace(
      /(先生|女士|老师|同学|经理|总监|负责人)$/u,
      '',
    );
    if (withoutPoliteSuffix.length >= 2) aliases.push(withoutPoliteSuffix);

    const compact = token.replace(/[-_\s]+/g, '');
    if (compact.length >= 2 && compact !== token) aliases.push(compact);

    return aliases;
  }

  private chineseNgrams(value: string, min: number, max: number) {
    const grams: string[] = [];
    for (let size = min; size <= max; size++) {
      if (value.length < size) continue;
      for (let i = 0; i <= value.length - size; i++) {
        grams.push(value.slice(i, i + size));
      }
    }

    return grams;
  }

  private normalizeLimit(value: number) {
    return Math.min(
      Math.max(Number.isFinite(value) ? Math.trunc(value) : 10, 1),
      50,
    );
  }

  private optionalString(value: unknown) {
    return typeof value === 'string' && value ? value : null;
  }

  private optionalNumber(value: unknown) {
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object' && 'toNumber' in value) {
      const maybeInteger = value as { toNumber?: () => number };
      return typeof maybeInteger.toNumber === 'function'
        ? maybeInteger.toNumber()
        : null;
    }

    return null;
  }
}

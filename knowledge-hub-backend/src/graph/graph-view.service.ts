import { randomUUID } from 'node:crypto';
import { analyze, factQuery, type Fact } from './graph-analysis';
import { ReviewDto } from './dto/review.dto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import neo4j, { ManagedTransaction } from 'neo4j-driver';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager, In, MoreThan } from 'typeorm';
import { CodeRepositoryEntity } from '../code/entities/code-repository.entity';
import { DocumentEntity, DocumentStatus } from '../document/entities/document.entity';
import { Neo4jService } from './neo4j.service';
import { QueryGraphDto } from './dto/query-graph.dto';
import { DeleteGraphNodeDto } from './dto/delete-graph-node.dto';
import { GraphSyncService } from './graph-sync.service';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { AuthorizationService } from '../rbac/authorization.service';
import { RBAC_PERMISSIONS, type RetrievalPermissionContext } from '../rbac/rbac.types';

export interface KnowledgeGraphNode {
  id: string;
  name: string;
  type:
    | 'document'
    | 'knowledge'
    | 'tag'
    | 'category'
    | 'code_repository'
    | 'code_file'
    | 'code_symbol';
  rawType?: string | null;
  displayContext?: string;
  categoryId?: string | null;
  value: number;
  updatedAt?: string | null;
}

export interface KnowledgeGraphLink {
  source: string;
  target: string;
  label: string;
  type: string;
  value: number;
  evidence?: {
    id: string;
    count: number;
  };
}

interface GraphAccessContext {
  userId: string | null;
  permissionCodes: string[];
  teamIds: string[];
  roleCodes: string[];
  isSystemAdmin: boolean;
  canReadCode: boolean;
}

interface GraphReadScope extends GraphAccessContext {
  documentIds: string[] | null;
  repositoryIds: string[] | null;
}

@Injectable()
export class GraphViewService {
  private readonly logger = new Logger(GraphViewService.name);

  constructor(
    private readonly neo4j: Neo4jService,
    private readonly graphSyncService: GraphSyncService,
    private readonly authorization: AuthorizationService,
    @InjectEntityManager() private readonly em: EntityManager,
  ) {}

  async overview(query: QueryGraphDto = {}, user?: AuthenticatedUser) {
    try {
      if (query.exportCheck && !user?.id) {
        throw new ForbiddenException('导出图谱需要重新验证当前用户权限');
      }
      const connected = await this.neo4j.ensureConnected();
      if (!connected) return this.emptyOverview();

      const access = await this.graphReadScope(user, undefined,
        [RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW, RBAC_PERMISSIONS.GRAPH_READ],
        Boolean(query.subgraph || query.exportCheck),
      );
      if (query.source === 'code' && !access.canReadCode) {
        throw new ForbiddenException('当前用户没有查看代码知识图谱的权限');
      }
      const limit = query.limit ?? 80;
      if (query.subgraph || query.exportCheck) {
        return { ...(await this.loadGraph(query, limit, access)), available: true };
      }
      const [stats, graph, hotNodes, recentNodes] = await Promise.all([
        this.loadStats(access),
        this.loadGraph(query, limit, access),
        this.loadHotNodes(access),
        this.loadRecentNodes(access),
      ]);

      return {
        stats,
        ...graph,
        hotNodes,
        recentNodes,
        available: true,
      };
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`知识图谱概览查询失败，已返回空图谱：${message}`);
      return this.emptyOverview();
    }
  }

  async listNodes(query: QueryGraphDto = {}, user?: AuthenticatedUser) {
    try {
      const connected = await this.neo4j.ensureConnected();
      if (!connected) return { items: [], total: 0, page: query.page ?? 1, pageSize: query.pageSize ?? 10 };
      const access = await this.graphReadScope(user, query.source, [RBAC_PERMISSIONS.GRAPH_NODE_VIEW, RBAC_PERMISSIONS.GRAPH_READ]);
      if (query.source === 'code' && !access.canReadCode) {
        throw new ForbiddenException('当前用户没有查看代码知识图谱的权限');
      }

      const page = query.page ?? 1;
      const pageSize = query.pageSize ?? 10;
      const keyword = query.keyword?.trim();
      const nodeType = query.nodeType?.trim();
      const source =
        query.source === 'code'
          ? 'code'
          : query.source === 'document'
            ? 'document'
            : 'all';

      return (
        (await this.neo4j.executeRead(async (tx) => {
          const result = await tx.run(
            `
            CALL {
              MATCH (d:Document)
              WHERE ${this.graphDocumentScope()}
              OPTIONAL MATCH (d)-[r]-()
              WITH d, count(r) AS relationCount
              RETURN d.id AS id,
                     d.title AS name,
                     'document' AS type,
                     'document' AS rawType,
                     d.categoryId AS categoryId,
                     d.updatedAt AS updatedAt,
                     relationCount AS relationCount
              UNION ALL
              MATCH (e:Entity)
              WHERE EXISTS {
                MATCH (d:Document {id: e.documentId})
                WHERE ${this.graphDocumentScope()}
              }
              OPTIONAL MATCH (e)-[r]-(neighbor)
              WHERE (type(r) = 'CANONICAL' AND neighbor:CanonicalEntity)
                OR neighbor.documentId = e.documentId
              WITH e, count(r) AS relationCount
              RETURN e.id AS id,
                     e.name AS name,
                     CASE
                       WHEN e.entityType IN ['table_cell', 'keyword'] THEN 'tag'
                       WHEN e.entityType IN ['category', 'business_category'] THEN 'category'
                       ELSE 'knowledge'
                     END AS type,
                     e.entityType AS rawType,
                     null AS categoryId,
                     e.updatedAt AS updatedAt,
                     relationCount AS relationCount
              UNION ALL
              MATCH (e:Entity)-[r:CANONICAL]->(ce:CanonicalEntity), (d:Document {id:e.documentId})
              WHERE ${this.graphDocumentScope()}
              WITH ce, count(DISTINCT r) AS relationCount, min(e.normalizedName) AS name, max(e.updatedAt) AS updatedAt
              RETURN 'canonical:' + ce.key AS id,
                     coalesce(name, ce.key) AS name,
                     'tag' AS type,
                     'canonical_entity' AS rawType,
                     null AS categoryId,
                     updatedAt AS updatedAt,
                     relationCount AS relationCount
              UNION ALL
              MATCH (r:CodeRepository)
              WHERE ${this.graphRepositoryScope()}
              OPTIONAL MATCH (r)-[rel]-()
              WITH r, count(rel) AS relationCount
              RETURN r.id AS id,
                     r.name AS name,
                     'code_repository' AS type,
                     'code_repository' AS rawType,
                     null AS categoryId,
                     r.updatedAt AS updatedAt,
                     relationCount AS relationCount
              UNION ALL
              MATCH (r:CodeRepository)-[:CONTAINS_FILE]->(f:CodeFile)
              WHERE ${this.graphRepositoryScope()}
              OPTIONAL MATCH (f)-[rel]-()
              WITH f, count(rel) AS relationCount
              RETURN f.id AS id,
                     f.relativePath AS name,
                     'code_file' AS type,
                     'code_file' AS rawType,
                     null AS categoryId,
                     f.updatedAt AS updatedAt,
                     relationCount AS relationCount
              UNION ALL
              MATCH (r:CodeRepository)-[:CONTAINS_FILE]->(:CodeFile)-[:DECLARES]->(s:CodeSymbol)
              WHERE ${this.graphRepositoryScope()}
              OPTIONAL MATCH (s)-[rel]-(neighbor)
              WHERE toString(neighbor.repositoryId) IN $repositoryIds
              WITH s, count(rel) AS relationCount
              RETURN s.id AS id,
                     s.qualifiedName AS name,
                     'code_symbol' AS type,
                     s.symbolKind AS rawType,
                     null AS categoryId,
                     s.updatedAt AS updatedAt,
                     relationCount AS relationCount
            }
            WITH id, name, type, rawType, categoryId, updatedAt, relationCount,
                 CASE type
                   WHEN 'document' THEN 0
                   WHEN 'knowledge' THEN 1
                   WHEN 'tag' THEN 2
                   WHEN 'category' THEN 3
                   WHEN 'code_repository' THEN 4
                   WHEN 'code_file' THEN 5
                   WHEN 'code_symbol' THEN 6
                   ELSE 9
                 END AS nodeTypeOrder
            WHERE ($keyword IS NULL OR toLower(name) CONTAINS toLower($keyword))
              AND ($nodeType IS NULL OR type = $nodeType OR rawType = $nodeType)
              AND ($source = 'all' OR ($source = 'document' AND type IN ['document', 'knowledge', 'tag', 'category']) OR ($source = 'code' AND type IN ['code_repository', 'code_file', 'code_symbol']))
            ORDER BY nodeTypeOrder ASC, relationCount DESC, toString(updatedAt) DESC, name ASC, id ASC
            WITH collect({
              id: id,
              name: name,
              type: type,
              rawType: rawType,
              categoryId: categoryId,
              updatedAt: updatedAt,
              relationCount: relationCount
            }) AS rows
            RETURN size(rows) AS total, rows[$skip..$end] AS items
            `,
            {
              keyword: keyword || null,
              nodeType: nodeType || null,
              source,
              skip: neo4j.int((page - 1) * pageSize),
              end: neo4j.int(page * pageSize),
              ...access,
            },
          );
          const record = result.records[0];
          const items = (
            (record?.get('items') ?? []) as Record<string, unknown>[]
          ).map((item) => ({
            id: String(item.id ?? ''),
            name: String(item.name ?? '-'),
            type: String(item.type ?? 'knowledge'),
            rawType: String(item.rawType ?? ''),
            categoryId:
              item.categoryId != null ? String(item.categoryId) : null,
            relationCount: this.toNumber(item.relationCount),
            updatedAt: this.toIso(item.updatedAt),
          }));

          return {
            items,
            total: this.toNumber(record?.get('total')),
            page,
            pageSize,
          };
        })) ?? { items: [], total: 0, page, pageSize }
      );
    } catch (error) {
      if (error instanceof ForbiddenException) throw error;
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`知识图谱节点列表查询失败，已返回空列表：${message}`);
      return {
        items: [],
        total: 0,
        page: query.page ?? 1,
        pageSize: query.pageSize ?? 10,
      };
    }
  }

  async deleteNode(dto: DeleteGraphNodeDto, user?: AuthenticatedUser) {
    const id = dto.id.trim();
    const type = dto.type;

    if (!id) {
      throw new BadRequestException('节点 id 不能为空');
    }

    if (id === this.rootNodeId()) {
      throw new BadRequestException('企业智能知识库为虚拟根节点，不能删除');
    }

    const connected = await this.neo4j.ensureConnected();
    if (!connected) {
      throw new ServiceUnavailableException(
        'Neo4j 当前不可用，无法删除图谱节点',
      );
    }
    const access = await this.graphAccess(user);
    await this.assertNodeManageable(id, type, access);

    if (type === 'document') {
      const exists = await this.documentGraphNodeExists(id);
      if (!exists) {
        throw new NotFoundException('未找到要删除的图谱节点');
      }

      await this.graphSyncService.deleteDocumentGraph(id, undefined, 0, false);
      return {
        id,
        type,
        deleted: 1,
        deletedRelationships: 0,
      };
    }

    const result = (await this.neo4j.executeWrite((tx) =>
      id.startsWith('canonical:')
        ? this.deleteMatchedNode(tx, 'MATCH (n:CanonicalEntity {key: $key})', {
            key: id.replace(/^canonical:/, ''),
          })
        : this.deleteMatchedNode(tx, 'MATCH (n:Entity {id: $id})', { id }),
    )) ?? { deleted: 0, deletedRelationships: 0 };

    if (!result.deleted) {
      throw new NotFoundException('未找到要删除的图谱节点');
    }

    if (!id.startsWith('canonical:')) {
      await this.cleanupOrphanCanonicalEntities();
    }

    return {
      id,
      type,
      ...result,
    };
  }

  private async assertNodeManageable(
    id: string,
    type: DeleteGraphNodeDto['type'],
    access: GraphAccessContext,
  ) {
    if (access.isSystemAdmin) return;
    if (!access.userId) throw new ForbiddenException('缺少用户身份');
    const allowed = await this.neo4j.executeRead(async (tx) => {
      const query =
        type === 'document'
          ? `MATCH (d:Document {id: $id}) RETURN count(d) > 0 AND all(x IN collect(d) WHERE x.authorId = $userId) AS allowed`
          : id.startsWith('canonical:')
            ? `MATCH (ce:CanonicalEntity {key: $key})<-[:CANONICAL]-(e:Entity)
               MATCH (d:Document {id: e.documentId})
               RETURN count(d) > 0 AND all(x IN collect(DISTINCT d) WHERE x.authorId = $userId) AS allowed`
            : `MATCH (e:Entity {id: $id})
               MATCH (d:Document {id: e.documentId})
               RETURN count(d) > 0 AND all(x IN collect(DISTINCT d) WHERE x.authorId = $userId) AS allowed`;
      const result = await tx.run(query, {
        id,
        key: id.replace(/^canonical:/, ''),
        userId: access.userId,
      });
      return Boolean(result.records[0]?.get('allowed'));
    });
    if (!allowed) {
      throw new ForbiddenException('当前用户无权删除该图谱节点');
    }
  }

  private async loadStats(access: GraphReadScope) {
    return (
      (await this.neo4j.executeRead(async (tx) => {
        const result = await tx.run(
          `
          CALL {
            MATCH (d:Document)
            WHERE ${this.graphDocumentScope()}
            RETURN count(d) AS documentNodes
          }
          CALL {
            MATCH (e:Entity)
            WHERE EXISTS {
              MATCH (d:Document {id: e.documentId})
              WHERE ${this.graphDocumentScope()}
            }
            RETURN count(e) AS knowledgeNodes
          }
          CALL {
            MATCH (ce:CanonicalEntity)
            WHERE EXISTS {
              MATCH (e:Entity)-[:CANONICAL]->(ce)
              MATCH (d:Document {id: e.documentId})
              WHERE ${this.graphDocumentScope()}
            }
            RETURN count(ce) AS tagNodes
          }
          CALL {
            MATCH (d2:Document)
            WHERE d2.categoryId IS NOT NULL AND ${this.graphDocumentScope('d2')}
            RETURN count(DISTINCT d2.categoryId) AS categoryTotal
          }
          CALL {
            MATCH (cr:CodeRepository)
            WHERE ${this.graphRepositoryScope('cr')}
            RETURN count(cr) AS codeRepositoryNodes
          }
          CALL {
            MATCH (cr2:CodeRepository)-[:CONTAINS_FILE]->(:CodeFile)-[:DECLARES]->(cs:CodeSymbol)
            WHERE ${this.graphRepositoryScope('cr2')}
            RETURN count(DISTINCT cs) AS codeSymbolNodes
          }
          CALL {
            MATCH (n)-[rel]-(m)
            WHERE (n:Document AND ${this.graphDocumentScope('n')})
               OR (m:Document AND ${this.graphDocumentScope('m')})
               OR (n:CodeRepository AND ${this.graphRepositoryScope('n')})
               OR (m:CodeRepository AND ${this.graphRepositoryScope('m')})
            RETURN count(DISTINCT rel) AS relationshipTotal
          }
          RETURN documentNodes + knowledgeNodes + tagNodes + codeRepositoryNodes + codeSymbolNodes AS nodeTotal,
                 relationshipTotal, documentNodes, knowledgeNodes, tagNodes, categoryTotal,
                 codeRepositoryNodes, codeSymbolNodes
        `,
          access,
        );
        const record = result.records[0];
        return {
          nodeTotal: this.toNumber(record?.get('nodeTotal')),
          relationshipTotal: this.toNumber(record?.get('relationshipTotal')),
          documentNodes: this.toNumber(record?.get('documentNodes')),
          knowledgeNodes: this.toNumber(record?.get('knowledgeNodes')),
          tagNodes: this.toNumber(record?.get('tagNodes')),
          categoryTotal: this.toNumber(record?.get('categoryTotal')),
          codeRepositoryNodes: this.toNumber(
            record?.get('codeRepositoryNodes'),
          ),
          codeSymbolNodes: this.toNumber(record?.get('codeSymbolNodes')),
        };
      })) ?? this.emptyStats()
    );
  }

  private async deleteMatchedNode(
    tx: ManagedTransaction,
    matchClause: string,
    params: Record<string, unknown>,
  ) {
    const result = await tx.run(
      `
      ${matchClause}
      OPTIONAL MATCH (n)-[r]-()
      WITH n, count(r) AS relationshipCount
      DETACH DELETE n
      RETURN 1 AS deleted, relationshipCount AS deletedRelationships
      `,
      params,
    );
    const record = result.records[0];
    return {
      deleted: this.toNumber(record?.get('deleted')),
      deletedRelationships: this.toNumber(record?.get('deletedRelationships')),
    };
  }

  private async documentGraphNodeExists(documentId: string) {
    const count =
      (await this.neo4j.executeRead(async (tx) => {
        const result = await tx.run(
          'MATCH (d:Document {id: $documentId}) RETURN count(d) AS count',
          { documentId },
        );
        return this.toNumber(result.records[0]?.get('count'));
      })) ?? 0;
    return count > 0;
  }

  private async cleanupOrphanCanonicalEntities() {
    await this.neo4j.executeWrite(async (tx) => {
      await tx.run(`
        MATCH (ce:CanonicalEntity)
        WHERE NOT EXISTS {
          MATCH (:Entity)-[:CANONICAL]->(ce)
        }
        DETACH DELETE ce
      `);
    });
  }

  private async loadGraph(
    query: QueryGraphDto,
    limit: number,
    access: GraphReadScope,
  ) {
    const keyword = query.keyword?.trim();
    const nodeType = query.nodeType?.trim();
    const categoryId = query.categoryId?.trim();
    const focusNodeId = query.focusNodeId?.trim() || undefined;
    const source =
      query.source === 'code'
        ? 'code'
        : query.source === 'document'
          ? 'document'
          : 'all';

    if (source === 'code') {
      return this.attachKnowledgeHubRoot(
        await this.loadCodeGraph(keyword, nodeType, limit, access, focusNodeId),
      );
    }

    const documentGraph = (await this.neo4j.executeRead(async (tx) => {
      const result = await tx.run(
        `
          MATCH (d:Document)
          WHERE ${this.graphDocumentScope()}
          OPTIONAL MATCH (e:Entity {documentId: d.id})
          OPTIONAL MATCH (e)-[:CANONICAL]->(ce:CanonicalEntity)
          WITH d,
               [entity IN collect(DISTINCT e) WHERE entity IS NOT NULL] AS allEntities,
               [tag IN collect(DISTINCT ce) WHERE tag IS NOT NULL] AS allTags
          WHERE ($categoryId IS NULL OR toString(d.categoryId) = $categoryId)
            AND (
              $focusNodeId IS NULL
              OR toString(d.id) = $focusNodeId
              OR any(entity IN allEntities WHERE toString(entity.id) = $focusNodeId)
              OR any(tag IN allTags WHERE 'canonical:' + toString(tag.key) = $focusNodeId)
            )
            AND (
              $focusNodeId IS NOT NULL
              OR
              $keyword IS NULL
              OR toLower(d.title) CONTAINS toLower($keyword)
              OR any(entity IN allEntities WHERE toLower(entity.name) CONTAINS toLower($keyword))
              OR any(tag IN allTags WHERE toLower(tag.name) CONTAINS toLower($keyword) OR toLower(tag.key) CONTAINS toLower($keyword))
            )
          // 聚焦节点时必须优先保留命中的实体，否则实体超过 10 个的文档可能把
          // 当前节点截掉，导致标签节点在全局图谱中显示为空。
          WITH d,
               allEntities,
               allTags,
               [entity IN allEntities WHERE
                 ($focusNodeId IS NULL AND $keyword IS NOT NULL AND toLower(entity.name) CONTAINS toLower($keyword))
                 OR toString(entity.id) = $focusNodeId
                 OR any(tag IN allTags WHERE
                   'canonical:' + toString(tag.key) = $focusNodeId
                   AND toString(entity.canonicalKey) = toString(tag.key)
                 )
               ] AS focusEntities
          WITH d,
               CASE
                 WHEN size(focusEntities) > 0 THEN
                   (focusEntities + [entity IN allEntities WHERE NOT (entity IN focusEntities)])[0..24]
                 ELSE allEntities[0..24]
               END AS entities
          ORDER BY d.updatedAt DESC
          LIMIT $documentLimit
          RETURN d, entities
          `,
        {
          keyword: keyword || null,
          categoryId: categoryId || null,
          focusNodeId: focusNodeId || null,
          documentLimit: neo4j.int(Math.max(8, Math.floor(limit / 4))),
          ...access,
        },
      );

      const docs: unknown[] = [];
      const entities: unknown[] = [];
      const canonicalEntities: unknown[] = [];
      const links: Array<Record<string, unknown>> = [];
      const entityIds = new Set<string>();
      const readable = access.documentIds === null
        ? await this.authorization.readableDocumentIds(
            result.records.map((record) => String(this.nodeProperties(record.get('d')).id ?? '')),
            access,
            'read',
          )
        : null;

      for (const record of result.records) {
        const doc = record.get('d');
        const docProps = this.nodeProperties(doc);
        const docId = String(docProps.id ?? '');
        if (readable && !readable.has(docId)) continue;
        if (doc) docs.push(doc);

        for (const entity of (record.get('entities') ?? []) as unknown[]) {
          if (!entity) continue;
          const entityProps = this.nodeProperties(entity);
          const entityId = String(entityProps.id ?? '');
          if (!entityId) continue;
          entityIds.add(entityId);
          entities.push(entity);
          if (docId) {
            links.push({
              source: docId,
              target: entityId,
              label: '引用',
              type: 'mentions',
            });
          }
        }
      }

      if (entityIds.size) {
        const relationResult = await tx.run(
          `
            MATCH (e1:Entity)-[:HAS_RELATION]->(r:Relation)-[:TO]->(e2:Entity)
            WHERE coalesce(r.review,'pending') <> 'rejected' AND e1.id IN $entityIds AND e2.id IN $entityIds
              AND e1.documentId = r.documentId AND e2.documentId = r.documentId
            MATCH (d:Document {id:r.documentId})
            WITH e1,e2,r, EXISTS {
              MATCH (r)-[:EVIDENCED_BY]->(src)
              WHERE ${this.boundOriginalClause()}
            } AS cited
            ORDER BY cited DESC, r.confidence DESC, r.id
            WITH e1,e2,r.relationType AS label,count(DISTINCT r) AS total,
                 head(collect(CASE WHEN cited THEN r.id END)) AS relationId
            RETURN e1.id AS source, e2.id AS target, label, relationId, total
            ORDER BY total DESC, source, target, label
            LIMIT 120
            `,
          { entityIds: [...entityIds] },
        );
        for (const record of relationResult.records) {
          links.push({
            source: record.get('source'),
            target: record.get('target'),
            label: record.get('label'),
            type: record.get('label'),
            ...(record.get('relationId') ? { evidence: {
              id: record.get('relationId'),
              count: this.toNumber(record.get('total')),
            } } : {}),
          });
        }

        const canonicalResult = await tx.run(
          `
            MATCH (e:Entity)-[:CANONICAL]->(ce:CanonicalEntity)
            WHERE e.id IN $entityIds
            RETURN e.id AS source, ce.key AS key, e.normalizedName AS name, e.updatedAt AS updatedAt
            ORDER BY source, key
            LIMIT 200
            `,
          { entityIds: [...entityIds] },
        );
        for (const record of canonicalResult.records) {
          const key = String(record.get('key') ?? '');
          if (!key) continue;

          canonicalEntities.push({ key, name: record.get('name'), updatedAt: record.get('updatedAt') });
          links.push({
            source: record.get('source'),
            target: this.canonicalNodeId(key),
            label: '标签',
            type: 'canonical',
          });
        }
      }

      return this.mapGraphData(
        docs,
        entities,
        canonicalEntities,
        links,
        nodeType || null,
      );
    })) ?? { nodes: [], links: [] };
    if (source === 'document' || !access.canReadCode)
      return this.attachKnowledgeHubRoot(documentGraph);

    const codeGraph = await this.loadCodeGraph(
      keyword,
      nodeType,
      limit,
      access,
      focusNodeId,
    );
    return this.attachKnowledgeHubRoot({
      nodes: [...documentGraph.nodes, ...codeGraph.nodes],
      links: [...documentGraph.links, ...codeGraph.links],
    });
  }

  async insights(user?: AuthenticatedUser) {
    const access = await this.graphReadScope(user, 'document', [RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW, RBAC_PERMISSIONS.GRAPH_READ]);
    const visibility = this.graphDocumentScope();
    if (!(await this.neo4j.ensureConnected()))
      throw new ServiceUnavailableException('Neo4j 不可用');
    return this.neo4j.executeRead(async (tx) => {
      const quality = await tx.run(
        `
      MATCH (d:Document) WHERE d.status=1 AND ${visibility}
      WITH d ORDER BY d.updatedAt DESC LIMIT 100
      RETURN d.id AS id,d.title AS title,d.extractionReport AS report,
      COUNT { MATCH (e:Entity {documentId:d.id}) } AS entities,
      COUNT { MATCH (r:Relation {documentId:d.id}) } AS relations,
      COUNT { MATCH (r:Relation {documentId:d.id}) WHERE EXISTS { MATCH (r)-[:EVIDENCED_BY]->(c) WHERE c.documentId=d.id } } AS cited,
      COUNT { MATCH (:Chunk {documentId:d.id}) } AS chunks`,
        { ...access },
      );
      const rows = await tx.run(factQuery(visibility), {
        ...access,
        query: '',
      });
      const facts = rows.records.map((r) => r.get('fact') as Fact);
      const entities = await tx.run(
        `MATCH (e:Entity),(d:Document {id:e.documentId}) WHERE d.status=1 AND ${visibility}
       RETURN e.id AS id,e.name AS name,e.entityType AS type,d.title AS title,e.identityKey AS identity ORDER BY name LIMIT 1000`,
        { ...access },
      );
      return {
        documents: quality.records.map((r) => ({
          id: r.get('id'),
          title: r.get('title'),
          report: JSON.parse(r.get('report') ?? 'null'),
          entities: this.toNumber(r.get('entities')),
          relations: this.toNumber(r.get('relations')),
          cited: this.toNumber(r.get('cited')),
          chunks: this.toNumber(r.get('chunks')),
        })),
        entities: entities.records.map((r) => r.toObject()),
        facts,
        ...analyze(facts),
      };
    });
  }

  async evidence(id: string, user?: AuthenticatedUser) {
    if (typeof id !== 'string' || !id.trim() || !user?.id) {
      throw new NotFoundException('原文不存在或无权查看');
    }
    const access = await this.graphAccess(user, true);
    const data = await this.neo4j.executeRead(async (tx) => {
      const rows = await tx.run(
        `MATCH (r:Relation {id:$id})-[:EVIDENCED_BY]->(src),(d:Document {id:r.documentId})
      WHERE ${this.boundOriginalClause()} AND d.status=1 AND ${this.documentVisibilityClause()}
        AND coalesce(r.review, 'pending') <> 'rejected'
      WITH d,r,src ORDER BY CASE WHEN src:Chunk THEN 0 ELSE 1 END, src.chunkIndex, src.blockIndex, src.id LIMIT 1
      OPTIONAL MATCH (c:Chunk {documentId:d.id}) WHERE src.pageNumber IS NOT NULL AND c.pageNumber=src.pageNumber
      WITH d,r,src,c ORDER BY c.chunkIndex LIMIT 50
      RETURN d.title AS title,d.id AS doc,
      CASE WHEN src.content CONTAINS r.evidenceText THEN r.evidenceText END AS quote,toFloat(src.pageNumber) AS page,
      src.content AS excerpt,collect(c.content) AS paragraphs`,
        { ...access, id },
      );
      return rows.records[0]?.toObject();
    });
    if (!data || !(await this.authorization.readableDocumentIds([String(data.doc)], access, 'read')).has(String(data.doc))) {
      throw new NotFoundException('原文不存在或无权查看');
    }
    return data;
  }

  async review(dto: ReviewDto, user?: AuthenticatedUser) {
    const access = await this.graphAccess(user);
    if (!access.userId) throw new ForbiddenException();
    const { id, action } = dto;
    const value = dto.value?.trim() || null;
    if (['correct', 'rename', 'merge'].includes(action) && !value)
      throw new BadRequestException('请填写修正内容');
    const entity = ['merge', 'split', 'rename'].includes(action);
    const match = entity
      ? 'MATCH (n:Entity {id:$id})'
      : 'MATCH (a:Entity)-[:HAS_RELATION]->(n:Relation {id:$id})-[:TO]->(b:Entity)';
    const write = entity
      ? action === 'rename'
        ? 'SET edit.name=$value,n.name=$value,n.identityKey=$key,edit.identityKey=$key'
        : 'SET edit.identityKey=$key,n.identityKey=$key'
      : `SET edit.status=$status,n.review=$status,edit.kind=coalesce($value,n.relationType),n.relationType=coalesce($value,n.relationType)
      WITH a,b,n,edit
      OPTIONAL MATCH (a)-[old:RELATES]->(b) DELETE old
      WITH DISTINCT a,b,n,edit
      CALL { WITH a,b MATCH (a)-[:HAS_RELATION]->(other:Relation)-[:TO]->(b) WHERE coalesce(other.review,'pending') <> 'rejected'
        MERGE (a)-[:RELATES {type:other.relationType}]->(b) }`;
    const result = await this.neo4j.executeWrite(async (tx) => {
      let key: string = randomUUID();
      if (action === 'merge') {
        const pair = await tx.run(
          `MATCH (x:Entity {id:$id}),(y:Entity {id:$value}),(d:Document {id:y.documentId}),(dx:Document {id:x.documentId})
        WHERE x<>y AND x.entityType=y.entityType AND d.status=1 AND dx.status=1 AND ($isSystemAdmin OR (d.authorId=$userId AND dx.authorId=$userId))
        WITH x,y,coalesce(y.identityKey,randomUUID()) AS k MERGE (edit:GraphEdit {key:y.id}) SET y.identityKey=k,edit.identityKey=k,edit.actor=$userId,edit.at=datetime() RETURN k`,
          { ...access, id, value },
        );
        if (!pair.records.length)
          throw new ForbiddenException('只能合并有管理权限的同类型实体');
        key = String(pair.records[0].get('k'));
      }
      const saved = await tx.run(
        `${match}
      MATCH (d:Document {id:n.documentId}) WHERE d.status=1 AND ($isSystemAdmin OR d.authorId=$userId)
      MERGE (edit:GraphEdit {key:$id}) SET edit.actor=$userId,edit.at=datetime()
      ${write}
      RETURN n.id AS id`,
        {
          ...access,
          id,
          key,
          value: action === 'correct' || action === 'rename' ? value : null,
          status: action === 'reject' ? 'rejected' : 'approved',
        },
      );
      if (!saved.records.length)
        throw new ForbiddenException('无权更改该图谱记录');
      return { id, action };
    });
    if (!result) throw new ServiceUnavailableException('图谱未连接');
    return result;
  }

  private async graphAccess(
    user?: AuthenticatedUser,
    fresh = false,
  ): Promise<GraphAccessContext> {
    const context = await this.authorization.resolveRetrievalContext(
      user?.id,
      user?.teamIds ?? [],
      fresh,
    );
    if (fresh && user && ![RBAC_PERMISSIONS.GRAPH_GLOBAL_VIEW, RBAC_PERMISSIONS.GRAPH_READ]
      .some((permission) => this.authorization.hasPermission(context, permission))) {
      throw new ForbiddenException('当前用户没有查看知识图谱的权限');
    }
    return {
      userId: context.userId,
      permissionCodes: context.permissionCodes,
      teamIds: context.teamIds,
      roleCodes: context.roleCodes,
      isSystemAdmin: context.isSystemAdmin,
      canReadCode: this.authorization.hasPermission(context, 'code:read'),
    };
  }

  private async graphReadScope(
    user: AuthenticatedUser | undefined,
    source: QueryGraphDto['source'],
    permissions: string[],
    slice = false,
  ): Promise<GraphReadScope> {
    const context = await this.authorization.resolveRetrievalContext(user?.id, user?.teamIds ?? [], true);
    if (user && !permissions.some((permission) => this.authorization.hasPermission(context, permission))) {
      throw new ForbiddenException('当前用户没有查看知识图谱的权限');
    }
    const access: GraphReadScope = {
      userId: context.userId,
      permissionCodes: context.permissionCodes,
      teamIds: context.teamIds,
      roleCodes: context.roleCodes,
      isSystemAdmin: context.isSystemAdmin,
      canReadCode: this.authorization.hasPermission(context, 'code:read'),
      documentIds: slice ? null : [],
      repositoryIds: slice ? null : [],
    };
    if (slice && user) return access;
    const [documentIds, repositoryIds] = await Promise.all([
      source !== 'code' ? this.readableGraphDocumentIds(context) : [],
      source !== 'document' && access.canReadCode ? this.readableRepositoryIds(access) : [],
    ]);
    return { ...access, documentIds, repositoryIds };
  }

  private async readableGraphDocumentIds(context: RetrievalPermissionContext) {
    if (context.userId && ![RBAC_PERMISSIONS.DOCUMENT_READ, RBAC_PERMISSIONS.DOCUMENT_READ_ALL]
      .some((permission) => this.authorization.hasPermission(context, permission))) return [];
    const ids: string[] = [];
    const pageSize = 1000;
    let cursor = '0';
    while (true) {
      const where = { id: MoreThan(cursor), deleted: false, status: DocumentStatus.Published };
      const docs = await this.em.find(DocumentEntity, {
        where: context.userId ? where : [{ ...where, isPublic: true }, { ...where, visibility: 'public' }],
        select: { id: true, status: true, isPublic: true, createBy: true, authorId: true,
          teamId: true, visibility: true, allowedRoleCodes: true, allowedUserIds: true, allowedTeamIds: true },
        order: { id: 'ASC' },
        take: pageSize,
      });
      for (const doc of docs) {
        if (context.userId ? this.authorization.canAccessDocument(doc, 'read', context) : doc.isPublic || doc.visibility === 'public') {
          ids.push(doc.id);
        }
      }
      if (docs.length < pageSize) return ids;
      cursor = docs[docs.length - 1].id;
    }
  }

  private async readableRepositoryIds(access: GraphAccessContext, ids?: string[]) {
    if (ids && !ids.length) return [];
    const repositories = await this.em.find(CodeRepositoryEntity, {
      ...(ids ? { where: { id: In(ids) } } : {}),
      select: { id: true, createdBy: true, isPublic: true, reviewStatus: true },
    });
    return repositories.filter((repository) =>
      access.isSystemAdmin || (repository.isPublic && repository.reviewStatus === 'approved') ||
      (access.userId && repository.createdBy === access.userId),
    ).map(({ id }) => id);
  }

  private graphDocumentScope(alias = 'd') {
    return `(${alias}.status = 1 AND (toString(${alias}.id) IN $documentIds OR ($documentIds IS NULL AND ${this.documentVisibilityClause(alias)})))`;
  }

  private graphRepositoryScope(alias = 'r') {
    return `(toString(${alias}.id) IN $repositoryIds OR ($repositoryIds IS NULL AND ${this.codeVisibilityClause(alias)}))`;
  }

  private boundOriginalClause() {
    return `(src.documentId = d.id AND (src:Chunk OR src:Block) AND trim(src.content) <> ''
      AND ((r.evidenceText <> '' AND src.content CONTAINS r.evidenceText) OR (src:Table AND r.source = 'table')))`;
  }

  private documentVisibilityClause(alias = 'd') {
    return `($isSystemAdmin = true OR coalesce(${alias}.isPublic, false) = true OR coalesce(${alias}.visibility, 'private') = 'public' OR ($userId IS NOT NULL AND (${alias}.authorId = $userId OR $userId IN coalesce(${alias}.allowedUserIds, []))) OR ${alias}.teamId IN $teamIds OR any(teamId IN coalesce(${alias}.allowedTeamIds, []) WHERE teamId IN $teamIds) OR any(roleCode IN coalesce(${alias}.allowedRoleCodes, []) WHERE roleCode IN $roleCodes))`;
  }

  private codeVisibilityClause(alias = 'r') {
    // 节点缺少新属性时按私有处理，避免旧图谱节点在权限属性补齐前发生越权展示。
    return `($isSystemAdmin = true OR (coalesce(${alias}.isPublic, false) = true AND coalesce(${alias}.reviewStatus, 'pending') = 'approved') OR ($userId IS NOT NULL AND ${alias}.createdBy = $userId))`;
  }

  private async loadCodeGraph(
    keyword: string | undefined,
    nodeType: string | undefined,
    limit: number,
    access: GraphReadScope,
    focusNodeId?: string,
  ) {
    return (
      (await this.neo4j.executeRead(async (tx) => {
        const result = await tx.run(
          `
          MATCH (r:CodeRepository)
          WHERE ${this.graphRepositoryScope()}
          OPTIONAL MATCH (r)-[:CONTAINS_FILE]->(f:CodeFile)
          OPTIONAL MATCH (f)-[:DECLARES]->(s:CodeSymbol)
          WITH r,
               [file IN collect(DISTINCT f) WHERE file IS NOT NULL] AS allFiles,
               [symbol IN collect(DISTINCT s) WHERE symbol IS NOT NULL] AS allSymbols
          WHERE (
              $focusNodeId IS NULL
              OR toString(r.id) = $focusNodeId
              OR any(file IN allFiles WHERE toString(file.id) = $focusNodeId)
              OR any(symbol IN allSymbols WHERE toString(symbol.id) = $focusNodeId)
            )
            AND (
              $focusNodeId IS NOT NULL
              OR
              $keyword IS NULL
              OR toLower(r.name) CONTAINS toLower($keyword)
              OR any(file IN allFiles WHERE toLower(file.relativePath) CONTAINS toLower($keyword))
              OR any(symbol IN allSymbols WHERE toLower(symbol.name) CONTAINS toLower($keyword) OR toLower(symbol.qualifiedName) CONTAINS toLower($keyword))
            )
          WITH r,
               allFiles,
               allSymbols,
               [file IN allFiles WHERE toString(file.id) = $focusNodeId] AS focusFiles,
               [symbol IN allSymbols WHERE toString(symbol.id) = $focusNodeId] AS focusSymbols
          WITH r,
               CASE
                 WHEN $focusNodeId IS NULL OR toString(r.id) = $focusNodeId THEN allFiles[0..18]
                 WHEN size(focusFiles) > 0 THEN
                   focusFiles + [file IN allFiles WHERE NOT (file IN focusFiles)][0..18]
                 WHEN size(focusSymbols) > 0 THEN
                   [file IN allFiles WHERE file.relativePath = focusSymbols[0].relativePath]
                   + [file IN allFiles WHERE file.relativePath <> focusSymbols[0].relativePath][0..18]
                 ELSE allFiles[0..18]
               END AS files,
               CASE
                 WHEN $focusNodeId IS NULL OR toString(r.id) = $focusNodeId THEN allSymbols[0..$symbolLimit]
                 WHEN size(focusSymbols) > 0 THEN
                   focusSymbols + [symbol IN allSymbols WHERE NOT (symbol IN focusSymbols)][0..$symbolLimit]
                 WHEN size(focusFiles) > 0 THEN
                   [symbol IN allSymbols WHERE symbol.relativePath = focusFiles[0].relativePath][0..$symbolLimit]
                 ELSE allSymbols[0..$symbolLimit]
               END AS symbols
          RETURN r, files, symbols
          ORDER BY r.updatedAt DESC
          LIMIT $repositoryLimit
          `,
          {
            keyword: keyword || null,
            focusNodeId: focusNodeId || null,
            symbolLimit: neo4j.int(Math.max(20, Math.floor(limit / 2))),
            repositoryLimit: neo4j.int(Math.max(1, Math.floor(limit / 35))),
            ...access,
          },
        );
        const nodes = new Map<string, KnowledgeGraphNode>();
        const links: KnowledgeGraphLink[] = [];
        const symbolIds: string[] = [];
        const candidates = result.records
          .map((record) => String(this.nodeProperties(record.get('r')).id ?? ''))
          .filter((id) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id));
        const readable = new Set(access.repositoryIds ?? await this.readableRepositoryIds(access, candidates));
        for (const record of result.records) {
          const repository = this.nodeProperties(record.get('r'));
          const repositoryId = String(repository.id ?? '');
          if (!readable.has(repositoryId)) continue;
          if (!nodeType || nodeType === 'code_repository') {
            nodes.set(repositoryId, {
              id: repositoryId,
              name: String(repository.name ?? ''),
              type: 'code_repository',
              rawType: 'code_repository',
              value: 52,
              updatedAt: this.toIso(repository.updatedAt),
            });
          }
          for (const file of (record.get('files') ?? []) as unknown[]) {
            const props = this.nodeProperties(file);
            const fileId = String(props.id ?? '');
            if (!fileId) continue;
            if (!nodeType || nodeType === 'code_file') {
              nodes.set(fileId, {
                id: fileId,
                name: String(props.relativePath ?? ''),
                type: 'code_file',
                rawType: 'code_file',
                value: 34,
                updatedAt: this.toIso(props.updatedAt),
              });
            }
            links.push({
              source: repositoryId,
              target: fileId,
              label: '包含文件',
              type: 'contains_file',
              value: 1,
            });
          }
          for (const symbol of (record.get('symbols') ?? []) as unknown[]) {
            const props = this.nodeProperties(symbol);
            const symbolId = String(props.id ?? '');
            if (!symbolId) continue;
            symbolIds.push(symbolId);
            if (
              !nodeType ||
              nodeType === 'code_symbol' ||
              nodeType === String(props.symbolKind ?? '')
            ) {
              nodes.set(symbolId, {
                id: symbolId,
                name: String(props.qualifiedName ?? props.name ?? ''),
                type: 'code_symbol',
                rawType: String(props.symbolKind ?? 'code_symbol'),
                displayContext: [repository.name, props.relativePath].filter(Boolean).join(' / '),
                value: 30,
                updatedAt: this.toIso(props.updatedAt),
              });
            }
            const fileId = `code-file:${repositoryId}:${String(props.relativePath ?? '')}`;
            links.push({
              source: fileId,
              target: symbolId,
              label: '声明',
              type: 'declares',
              value: 1,
            });
          }
        }
        if (symbolIds.length) {
          const calls = await tx.run(
            `
            MATCH (from:CodeSymbol)-[r:CALLS]->(to:CodeSymbol)
            WHERE from.id IN $symbolIds AND to.id IN $symbolIds
            RETURN from.id AS source, to.id AS target, r.confidence AS confidence
            LIMIT 120
            `,
            { symbolIds: [...new Set(symbolIds)] },
          );
          for (const record of calls.records) {
            links.push({
              source: String(record.get('source') ?? ''),
              target: String(record.get('target') ?? ''),
              label: `调用（${String(record.get('confidence') ?? 'inferred')}）`,
              type: 'calls',
              value: 1,
            });
          }
        }
        return {
          nodes: [...nodes.values()],
          links: links.filter(
            (link) => nodes.has(link.source) && nodes.has(link.target),
          ),
        };
      })) ?? { nodes: [], links: [] }
    );
  }

  private async loadHotNodes(access: GraphReadScope) {
    return (
      (await this.neo4j.executeRead(async (tx) => {
        const result = await tx.run(
          `
          MATCH (e:Entity)
          WHERE EXISTS {
            MATCH (d:Document {id: e.documentId})
            WHERE ${this.graphDocumentScope()}
          }
          OPTIONAL MATCH (e)-[r]-(neighbor)
          WHERE (type(r) = 'CANONICAL' AND neighbor:CanonicalEntity) OR neighbor.documentId = e.documentId
          WITH e, count(r) AS count
          RETURN e.id AS id, e.name AS name, e.entityType AS type, count
          ORDER BY count DESC, e.updatedAt DESC
          LIMIT 5
        `,
          access,
        );
        return result.records.map((record) => ({
          id: String(record.get('id') ?? ''),
          name: String(record.get('name') ?? '-'),
          type: String(record.get('type') ?? 'knowledge'),
          count: this.toNumber(record.get('count')),
        }));
      })) ?? []
    );
  }

  private async loadRecentNodes(access: GraphReadScope) {
    return (
      (await this.neo4j.executeRead(async (tx) => {
        const result = await tx.run(
          `
          MATCH (d:Document)
          WHERE ${this.graphDocumentScope()}
          RETURN d.id AS id, d.title AS name, 'document' AS type, d.updatedAt AS updatedAt
          ORDER BY d.updatedAt DESC
          LIMIT 5
        `,
          access,
        );
        return result.records.map((record) => ({
          id: String(record.get('id') ?? ''),
          name: String(record.get('name') ?? '-'),
          type: String(record.get('type') ?? 'document'),
          updatedAt: this.toIso(record.get('updatedAt')),
        }));
      })) ?? []
    );
  }

  private mapGraphData(
    docs: unknown[],
    entities: unknown[],
    canonicalEntities: unknown[],
    links: Array<Record<string, unknown>>,
    nodeType?: string | null,
  ) {
    const nodesById = new Map<string, KnowledgeGraphNode>();
    const documentTitles = new Map<string, string>();

    for (const doc of docs) {
      const props = this.nodeProperties(doc);
      const id = String(props.id ?? '');
      if (!id) continue;
      const title = String(props.title ?? props.name ?? '');
      if (title) documentTitles.set(id, title);
      nodesById.set(id, {
        id,
        name: title,
        type: 'document',
        rawType: 'document',
        categoryId: props.categoryId != null ? String(props.categoryId) : null,
        value: 46,
        updatedAt: this.toIso(props.updatedAt),
      });
    }

    for (const entity of entities) {
      const props = this.nodeProperties(entity);
      const id = String(props.id ?? '');
      if (!id) continue;
      const rawType = String(props.entityType ?? 'knowledge');
      const type = this.mapEntityType(rawType);
      if (nodeType && type !== nodeType && rawType !== nodeType) continue;
      nodesById.set(id, {
        id,
        name: String(props.name ?? props.normalizedName ?? ''),
        type,
        rawType,
        displayContext: documentTitles.get(String(props.documentId ?? '')),
        value: type === 'tag' ? 30 : 36,
        updatedAt: this.toIso(props.updatedAt),
      });
    }

    if (!nodeType || nodeType === 'tag') {
      for (const canonicalEntity of canonicalEntities) {
        const props = this.nodeProperties(canonicalEntity);
        const key = String(props.key ?? '');
        if (!key) continue;

        const id = this.canonicalNodeId(key);
        nodesById.set(id, {
          id,
          name: String(props.name ?? key),
          type: 'tag',
          rawType: 'canonical_entity',
          value: 32,
          updatedAt: this.toIso(props.updatedAt),
        });
      }
    }

    const normalizedLinks = links
      .map((link) => ({
        source: String(link.source ?? ''),
        target: String(link.target ?? ''),
        label: String(link.label ?? '关联'),
        type: String(link.type ?? 'relates'),
        ...(link.evidence
          ? { evidence: link.evidence as KnowledgeGraphLink['evidence'] }
          : {}),
        value: 1,
      }))
      .filter(
        (link) => nodesById.has(link.source) && nodesById.has(link.target),
      );

    return {
      nodes: [...nodesById.values()],
      links: normalizedLinks,
    };
  }

  /**
   * “企业智能知识库”是图谱页面的虚拟根节点，并不写入 Neo4j。
   *
   * 它只表达“本系统管理这些文档和代码库”的展示归属，不能被误解为文档内容
   * 与代码符号已经建立了语义关系。统一在返回给页面前补边，可避免将虚拟数据
   * 混入可重建的真实图谱索引，也能同时覆盖“全部图谱”“文档图谱”“代码图谱”。
   */
  private attachKnowledgeHubRoot(graph: {
    nodes: KnowledgeGraphNode[];
    links: KnowledgeGraphLink[];
  }) {
    const managedNodes = graph.nodes.filter(
      (node) => node.type === 'document' || node.type === 'code_repository',
    );
    if (!managedNodes.length) return graph;

    const root: KnowledgeGraphNode = {
      id: this.rootNodeId(),
      name: '企业智能知识库',
      type: 'category',
      rawType: 'knowledge_hub_root',
      value: 58,
      updatedAt: null,
    };
    const rootLinks: KnowledgeGraphLink[] = managedNodes.map((node) => ({
      source: root.id,
      target: node.id,
      label: node.type === 'code_repository' ? '包含代码库' : '包含文档',
      type:
        node.type === 'code_repository'
          ? 'contains_code_repository'
          : 'contains_document',
      value: 1,
    }));
    return {
      nodes: [root, ...graph.nodes.filter((node) => node.id !== root.id)],
      links: [...rootLinks, ...graph.links],
    };
  }

  private nodeProperties(node: unknown) {
    if (!node || typeof node !== 'object') return {};
    const maybeNode = node as { properties?: Record<string, unknown> };
    return maybeNode.properties ?? (node as Record<string, unknown>);
  }

  private mapEntityType(rawType: string): KnowledgeGraphNode['type'] {
    if (rawType === 'section' || rawType === 'heading') return 'knowledge';
    if (rawType === 'table_cell' || rawType === 'keyword') return 'tag';
    if (rawType === 'category' || rawType === 'business_category') {
      return 'category';
    }
    return 'knowledge';
  }

  private rootNodeId() {
    return 'knowledge-hub-root';
  }

  private canonicalNodeId(key: string) {
    return `canonical:${key}`;
  }

  private emptyOverview() {
    return {
      available: false,
      stats: this.emptyStats(),
      nodes: [],
      links: [],
      hotNodes: [],
      recentNodes: [],
    };
  }

  private emptyStats() {
    return {
      nodeTotal: 0,
      relationshipTotal: 0,
      documentNodes: 0,
      knowledgeNodes: 0,
      tagNodes: 0,
      categoryTotal: 0,
      codeRepositoryNodes: 0,
      codeSymbolNodes: 0,
    };
  }

  private toNumber(value: unknown) {
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object' && 'toNumber' in value) {
      return (value as { toNumber: () => number }).toNumber();
    }
    const numeric = Number(value ?? 0);
    return Number.isFinite(numeric) ? numeric : 0;
  }

  private toIso(value: unknown) {
    if (!value) return null;
    if (typeof value === 'string') return value;
    if (typeof value === 'object' && 'toString' in value) {
      return value.toString();
    }
    return null;
  }
}

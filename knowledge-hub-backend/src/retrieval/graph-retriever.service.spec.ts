import { GraphRetrieverService } from './graph-retriever.service';

describe('GraphRetrieverService', () => {
  it('builds a graph query over Entity, Relation and Chunk', async () => {
    const tx = {
      run: jest.fn().mockResolvedValue({
        records: [
          {
            get: jest.fn((key: string) => {
              const values: Record<string, unknown> = {
                chunkId: 'chunk-1',
                documentId: 'doc-1',
                documentTitle: '员工考勤表',
                content: '张三 8 月考勤正常',
                headingPath: '考勤',
                pageNumber: 1,
                pageIndex: 0,
                bbox: [1, 2, 3, 4],
                layoutType: 'table',
                buildFingerprint: 'fp-1',
                contentHash: 'hash-1',
                entityName: '张三',
                relationType: 'table_association',
              };

              return values[key];
            }),
          },
        ],
      }),
    };
    const neo4j = {
      isEnabled: true,
      ensureConnected: jest.fn().mockResolvedValue(true),
      executeRead: jest.fn((work) => work(tx)),
    };
    const em = { find: jest.fn().mockResolvedValue([{ id: 'doc-1' }]) };
    const authorization = {
      resolveRetrievalContext: jest.fn().mockResolvedValue({}),
      canAccessDocument: jest.fn().mockReturnValue(true),
    };
    const service = new GraphRetrieverService(neo4j as never, em as never, authorization as never);

    const results = await service.retrieve('张三 关系', { topK: 5 });

    expect(tx.run).toHaveBeenCalledTimes(2);
    const [statement, parameters] = tx.run.mock.calls[1];
    expect(statement).toContain('MATCH (e:Entity)');
    expect(statement).toContain('OPTIONAL MATCH (e)-[:HAS_ALIAS]->');
    expect(statement).toContain(
      '(e)-[:HAS_RELATION]->(r:Relation)-[:TO]->(target:Entity)',
    );
    expect(statement).toContain(
      '(target:Entity)-[:HAS_RELATION]->(r:Relation)-[:TO]->(e)',
    );
    expect(statement).toContain('chunk.documentId = r.documentId');
    expect(statement).toContain('head(collect(');
    expect(statement).toContain('EVIDENCED_BY');
    expect(statement).toContain('CALL {');
    expect(statement).toContain('ORDER BY graphScore DESC');
    expect(parameters).toEqual(
      expect.objectContaining({
        keywords: ['张三'],
        userId: null,
        roleCodes: [],
        teamIds: [],
        isSystemAdmin: false,
      }),
    );
    expect(parameters.limit.toNumber()).toBe(5);
    expect(results[0]).toEqual(
      expect.objectContaining({
        chunkId: 'chunk-1',
        documentId: 'doc-1',
        entityName: '张三',
        relationType: 'table_association',
        source: 'graph',
      }),
    );
  });
});

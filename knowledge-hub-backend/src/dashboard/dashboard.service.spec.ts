import { DashboardService } from './dashboard.service';

describe('DashboardService', () => {
  it('always limits recent operations to the current user and returns the account username', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          operation_time: '2026-09-20T02:00:00.000Z',
          operator_name: 'yangjia',
          operation_type: 'AI问答',
          operation_content: '通过AI问答获得了答案：测试问题',
          related_title: null,
          related_id: 'session-1',
          related_content_id: null,
          related_citations: null,
        },
      ]);
    const entityManager = { query };
    const contentModel = {};
    const authorization = {
      resolveUserContext: jest.fn().mockResolvedValue({
        userId: 'user-1',
        teamIds: [],
        isSystemAdmin: true,
      }),
    };
    const service = new DashboardService(
      entityManager as never,
      contentModel as never,
      authorization as never,
    );

    const result = await service.getOverview('today', {
      id: 'user-1',
      roleCodes: [],
      teamIds: [],
    });

    const [recentOperationsSql, recentOperationsParameters] =
      query.mock.calls[3];
    expect(recentOperationsParameters).toEqual(['user-1']);
    expect(recentOperationsSql).toContain(
      'LEFT JOIN kh_user account ON CAST(account.id AS TEXT) = operations.operator_id',
    );
    expect(recentOperationsSql).toContain(
      "COALESCE(account.username, operations.operator_id, '系统用户') AS operator_name",
    );
    expect(recentOperationsSql).not.toContain('$1::text IS NULL');
    expect(result.recentOperations).toEqual([
      expect.objectContaining({ operatorName: 'yangjia' }),
    ]);
  });
});

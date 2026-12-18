import { HybridRetrieverService } from './hybrid-retriever.service';

it.each(['retrieveKeyword', 'retrieveSemantic'] as const)(
  '%s shares only pending requests with identical scope',
  async (method) => {
    const search = jest.fn(async () => []);
    const service = new HybridRetrieverService(
      { embed: async () => [1] } as never,
      { searchChunksByKeyword: search, searchChunksByVector: search } as never,
    );
    const run = (userId = 'a', permissionVersion = 1, doc = 'x', team = 't') =>
      service[method]('query', {
        user: { userId, permissionVersion, teamIds: [team] },
        topK: 2,
        documentIds: [doc],
      });
    await Promise.all([
      run(), run(), run('b'), run('a', 2), run('a', 1, 'y'), run('a', 1, 'x', 's'),
    ]);
    expect(search).toHaveBeenCalledTimes(5);
    await run();
    expect(search).toHaveBeenCalledTimes(6);
  },
);

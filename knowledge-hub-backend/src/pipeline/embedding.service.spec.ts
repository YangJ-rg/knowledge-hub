import { OpenAIEmbeddings } from '@langchain/openai';
import { EmbeddingService } from './embedding.service';

it('shares only identical query embeddings and leaves batch writes independent', async () => {
  const embed = jest
    .spyOn(OpenAIEmbeddings.prototype, 'embedDocuments')
    .mockResolvedValue([[1, 2]]);
  try {
    const runtime = { model: 'a', apiKey: 'test' };
    const service = new EmbeddingService(
      { get: () => ({ embedding: { dimension: 2, ...runtime } }) } as never,
      { getRuntime: async () => runtime } as never,
    );
    const [first, second] = await Promise.all([
      service.embed('x'),
      service.embed('x'),
    ]);
    first[0] = 0;
    expect(second[0]).toBe(1);
    expect(embed).toHaveBeenCalledTimes(1);
    await service.embedBatch(['x']);
    runtime.model = 'b';
    await service.embed('x');
    await service.embed('y');
    expect(embed).toHaveBeenCalledTimes(4);
  } finally {
    embed.mockRestore();
  }
});

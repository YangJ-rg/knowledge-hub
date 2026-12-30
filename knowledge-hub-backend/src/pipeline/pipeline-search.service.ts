import { Injectable, Optional } from '@nestjs/common';
import { EmbeddingService } from './embedding.service';
import { ChunkSearchHit, VectorIndexService } from './vector-index.service';
import { AuthorizationService } from '../rbac/authorization.service';

@Injectable()
export class PipelineSearchService {
  constructor(
    private readonly embeddingService: EmbeddingService,
    private readonly vectorIndexService: VectorIndexService,
    @Optional() private readonly authorization?: AuthorizationService,
  ) {}

  async searchChunks(
    query: string,
    k = 10,
    userId?: string,
    teamIds: string[] = [],
  ): Promise<ChunkSearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const vector = await this.embeddingService.embed(trimmed);

    const context = this.authorization
      ? await this.authorization.resolveRetrievalContext(userId, teamIds, true)
      : undefined;
    const hits = await this.vectorIndexService.searchChunksByVector(vector, {
      k,
      userId: context?.userId,
      teamIds: context?.teamIds,
      roleCodes: context?.roleCodes,
      permissionCodes: context?.permissionCodes,
      isSystemAdmin: context?.isSystemAdmin,
    });
    return await this.authorization?.filterReadableDocumentEvidence(hits, { userId, teamIds }) ?? [];
  }
}

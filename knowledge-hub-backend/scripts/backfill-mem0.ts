import 'reflect-metadata';
import dataSource from '../src/config/typeorm-data-source';
import {
  MEM0_CONFIG_NAMESPACE,
  type Mem0Config,
} from '../src/config/mem0.config';
import { Mem0Service } from '../src/memory/mem0.service';
import { UserMemoryEntity } from '../src/memory/entities/user-memory.entity';

function numberEnv(name: string, fallback: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isFinite(value) || value < 1) {
    throw new Error(`${name} must be a positive number`);
  }
  return Math.floor(value);
}

async function main() {
  const dryRun = ['1', 'true', 'yes', 'on'].includes(
    (process.env.MEM0_BACKFILL_DRY_RUN ?? '').toLowerCase(),
  );
  const config: Mem0Config = {
    enabled: true,
    baseUrl: (process.env.MEM0_BASE_URL ?? 'http://localhost:8888').replace(
      /\/$/,
      '',
    ),
    apiKey: process.env.MEM0_API_KEY ?? '',
    timeoutMs: numberEnv('MEM0_TIMEOUT_MS', 5000),
    topK: numberEnv('MEM0_TOP_K', 5),
    failOpen: false,
  };
  const configService = {
    get: (namespace: string) =>
      namespace === MEM0_CONFIG_NAMESPACE ? config : undefined,
  };
  const mem0 = new Mem0Service(configService as never);
  if (!dryRun && !mem0.enabled) {
    throw new Error('Set MEM0_API_KEY before running the Mem0 backfill');
  }

  const limit = numberEnv('MEM0_BACKFILL_LIMIT', 10000);

  await dataSource.initialize();
  try {
    const repository = dataSource.getRepository(UserMemoryEntity);
    const rows = await repository.find({
      where: { deleted: false },
      order: { createdAt: 'ASC' },
      take: limit,
    });
    const candidates = rows.filter((row) => row.userId?.trim());
    let accepted = 0;
    let linked = 0;

    for (const memory of candidates) {
      if (dryRun) {
        accepted += 1;
        continue;
      }
      const results = await mem0.addText({
        userId: memory.userId!,
        text: memory.content,
        metadata: {
          source: 'knowledge-hub-backfill',
          knowledgeHubMemoryId: memory.id,
          memoryType: memory.memoryType,
          importance: Number(memory.importance),
          confidence: Number(memory.confidence),
        },
      });
      accepted += 1;
      const ids = (results ?? [])
        .map((result) => result.id)
        .filter(Boolean) as string[];
      if (ids.length) {
        memory.metadata = {
          ...(memory.metadata ?? {}),
          mem0Ids: ids.slice(0, 8),
          mem0BackfilledAt: new Date().toISOString(),
        };
        await repository.save(memory);
        linked += 1;
      }
      if (accepted % 25 === 0) {
        console.log(`Mem0 backfill progress: ${accepted}/${candidates.length}`);
      }
    }

    console.log(
      JSON.stringify({
        dryRun,
        scanned: rows.length,
        candidates: candidates.length,
        accepted,
        linked,
      }),
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    `Mem0 backfill failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});

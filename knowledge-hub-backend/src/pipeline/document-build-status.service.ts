import { randomUUID } from 'crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';
import {
  PIPELINE_CONFIG_NAMESPACE,
  type PipelineConfig,
} from '../config/pipeline.config';

export type BuildTarget = 'search' | 'rag' | 'kg';
export type BuildAction = 'index' | 'delete';
export type BuildStatus =
  'pending' | 'running' | 'success' | 'failed' | 'skipped';

export interface BuildRunInput {
  documentId: string;
  target: BuildTarget;
  action?: BuildAction;
  pipelineRunId?: string | null;
  buildId: string;
  contentVersion?: number | null;
  buildFingerprint?: string | null;
}

export interface FinishBuildInput {
  id: string;
  chunkCount?: number | null;
  parentChunkCount?: number | null;
  blockCount?: number | null;
  retryCount?: number | null;
  errorMessage?: string | null;
}

export interface SuccessfulBuildRecord {
  buildId: string;
  contentVersion: number | null;
  chunkCount: number | null;
  blockCount: number | null;
  parentChunkCount?: number | null;
}

/**
 * 文档入库构建状态服务。
 *
 * 负责记录 Search / RAG / KG 每次构建的状态、版本、指纹、耗时和错误。
 * TypeORM 当前 synchronize=false，因此这里沿用 outbox 的方式启动时确保表存在。
 */
@Injectable()
export class DocumentBuildStatusService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(DocumentBuildStatusService.name);
  private readonly config: PipelineConfig['buildStatus'];
  private staleSweepTimer: NodeJS.Timeout | null = null;

  constructor(
    @InjectEntityManager()
    private readonly em: EntityManager,
    configService: ConfigService,
  ) {
    const pipelineConfig = configService.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );
    if (!pipelineConfig) {
      throw new Error('Pipeline 配置未加载');
    }

    this.config = pipelineConfig.buildStatus;
  }

  async onModuleInit() {
    await this.ensureTable();
    await this.markStaleRunningBuilds();
    this.staleSweepTimer = setInterval(() => {
      void this.markStaleRunningBuilds().catch((error: unknown) => {
        this.logger.warn(`构建状态清扫失败：${error instanceof Error ? error.name : 'unknown'}`);
      });
    }, this.config.staleSweepIntervalMs);
  }

  onModuleDestroy() {
    if (this.staleSweepTimer) {
      clearInterval(this.staleSweepTimer);
      this.staleSweepTimer = null;
    }
  }

  // Session locks keep the status writes visible while RAG runs. On process
  // loss PostgreSQL releases the lock, so a redelivery can recover immediately.
  async withRagDocumentLock<T>(
    documentId: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.withDocumentLock(`kh-rag:${documentId}`, async (manager) => {
      await this.failInterruptedRagRuns(documentId, manager);
      return work(manager);
    });
  }

  async withKgDocumentLock<T>(
    documentId: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    return this.withDocumentLock(`kh-kg:${documentId}`, work);
  }

  private async withDocumentLock<T>(
    key: string,
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    for (;;) {
      const runner = this.em.connection.createQueryRunner();
      let locked = false;
      try {
        const [result] = await runner.query(
          'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS locked',
          [key],
        );
        locked = result?.locked === true;
        if (locked) {
          return await work(runner.manager);
        }
      } finally {
        try {
          if (locked) {
            await runner.query(
              'SELECT pg_advisory_unlock(hashtextextended($1, 0))',
              [key],
            );
          }
        } finally {
          await runner.release();
        }
      }
      // A waiting duplicate does not reserve a database connection.
      await delay(250);
    }
  }

  private async failInterruptedRagRuns(documentId: string, manager: EntityManager) {
    await manager.query(
      `UPDATE kh_document_build_status
       SET status = 'failed', finished_at = NOW(),
           duration_ms = LEAST(2147483647, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000)))::INT,
           error_message = 'RAG 构建中断，由后续处理接管', updated_at = NOW()
       WHERE document_id = $1 AND target = 'rag' AND status = 'running'`,
      [documentId],
    );
  }

  async start(input: BuildRunInput, manager = this.em): Promise<string> {
    const id = randomUUID();

    await manager.query(
      `
      INSERT INTO kh_document_build_status (
        id,
        document_id,
        target,
        action,
        pipeline_run_id,
        build_id,
        content_version,
        build_fingerprint,
        status,
        started_at,
        created_at,
        updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'running', NOW(), NOW(), NOW())
      `,
      [
        id,
        input.documentId,
        input.target,
        input.action ?? 'index',
        input.pipelineRunId ?? null,
        input.buildId,
        input.contentVersion ?? null,
        input.buildFingerprint ?? null,
      ],
    );

    return id;
  }

  async markSuccess(input: FinishBuildInput, manager = this.em) {
    await this.finish(input, 'success', manager);
  }

  async markSkipped(input: FinishBuildInput, manager = this.em) {
    await this.finish(input, 'skipped', manager);
  }

  async markFailed(input: FinishBuildInput, manager = this.em) {
    await this.finish(input, 'failed', manager);
  }

  async hasSuccessfulFingerprint(
    documentId: string,
    target: BuildTarget,
    buildFingerprint?: string | null,
    action: BuildAction = 'index',
  ): Promise<boolean> {
    return Boolean(
      await this.findSuccessfulFingerprint(
        documentId,
        target,
        buildFingerprint,
        action,
      ),
    );
  }

  async findSuccessfulFingerprint(
    documentId: string,
    target: BuildTarget,
    buildFingerprint?: string | null,
    action: BuildAction = 'index',
    manager = this.em,
  ): Promise<SuccessfulBuildRecord | null> {
    if (!buildFingerprint) return null;

    const rows = await manager.query(
      `
      SELECT build_id,
             content_version,
             chunk_count,
             parent_chunk_count,
             block_count
      FROM kh_document_build_status
      WHERE document_id = $1
        AND target = $2
        AND action = $3
        AND build_fingerprint = $4
        AND status = 'success'
      ORDER BY created_at DESC
      LIMIT 1
      `,
      [documentId, target, action, buildFingerprint],
    );

    const row = rows[0] as
      | {
          build_id?: string;
          content_version?: number | null;
          chunk_count?: number | null;
          parent_chunk_count?: number | null;
          block_count?: number | null;
        }
      | undefined;
    if (!row?.build_id) return null;

    return {
      buildId: row.build_id,
      contentVersion: row.content_version ?? null,
      chunkCount: row.chunk_count ?? null,
      parentChunkCount: row.parent_chunk_count ?? null,
      blockCount: row.block_count ?? null,
    };
  }

  private async finish(input: FinishBuildInput, status: BuildStatus, manager: EntityManager) {
    await manager.query(
      `
      UPDATE kh_document_build_status
      SET status = $2,
          finished_at = NOW(),
          duration_ms = LEAST(2147483647, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000)))::INT,
          chunk_count = COALESCE($3, chunk_count),
          block_count = COALESCE($4, block_count),
          retry_count = COALESCE($5, retry_count),
          error_message = $6,
          parent_chunk_count = COALESCE($7, parent_chunk_count),
          updated_at = NOW()
      WHERE id = $1 AND status = 'running'
      `,
      [
        input.id,
        status,
        input.chunkCount ?? null,
        input.blockCount ?? null,
        input.retryCount ?? null,
        input.errorMessage ?? null,
        input.parentChunkCount ?? null,
      ],
    );
  }

  private async ensureTable() {
    await this.em.query(`
      CREATE TABLE IF NOT EXISTS kh_document_build_status (
        id UUID PRIMARY KEY,
        document_id VARCHAR NOT NULL,
        target VARCHAR NOT NULL,
        action VARCHAR NOT NULL DEFAULT 'index',
        pipeline_run_id UUID,
        build_id UUID NOT NULL,
        content_version INT,
        build_fingerprint VARCHAR,
        status VARCHAR NOT NULL,
        started_at TIMESTAMP,
        finished_at TIMESTAMP,
        duration_ms INT,
        chunk_count INT,
        parent_chunk_count INT,
        block_count INT,
        retry_count INT,
        error_message TEXT,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      )
    `);
    await this.em.query(`
      ALTER TABLE kh_document_build_status
      ADD COLUMN IF NOT EXISTS action VARCHAR NOT NULL DEFAULT 'index',
      ADD COLUMN IF NOT EXISTS parent_chunk_count INT
    `);
    await this.em.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_doc_target
      ON kh_document_build_status (document_id, target, action, created_at DESC)
    `);
    await this.em.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_fingerprint
      ON kh_document_build_status (document_id, target, action, build_fingerprint, status)
    `);
    await this.em.query(`
      CREATE INDEX IF NOT EXISTS idx_kh_document_build_status_run
      ON kh_document_build_status (pipeline_run_id, target)
    `);
  }

  private async markStaleRunningBuilds() {
    const staleBefore = new Date(Date.now() - this.config.runningStaleMs);
    const result = await this.em.query(
      `
      UPDATE kh_document_build_status
      SET status = 'failed',
          finished_at = NOW(),
          duration_ms = LEAST(2147483647, GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000)))::INT,
          error_message = COALESCE(error_message, $2),
          updated_at = NOW()
      WHERE status = 'running'
        AND started_at < $1
        AND CASE WHEN target = 'rag' THEN
          pg_try_advisory_xact_lock(hashtextextended('kh-rag:' || document_id, 0))
        ELSE TRUE END
      `,
      [
        staleBefore,
        `构建运行超过 ${this.config.runningStaleMs}ms，已自动标记为超时失败`,
      ],
    );
    const affected = Array.isArray(result) ? result[1] : 0;
    if (affected) {
      this.logger.warn(`已收敛超时 running 构建记录：count=${affected}`);
    }
  }
}

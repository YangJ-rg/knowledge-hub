import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { StoredCodeGlossaryEntry } from './code-glossary.types';

export type CodeRepositoryReviewStatus = 'pending' | 'approved' | 'rejected';

/**
 * 一份可被代码问答使用的、只读的本地代码库配置。
 *
 * rootPath 不是由前端任意传入的路径：首版只允许服务端通过环境变量配置的目录。
 * 这样同步器始终工作在明确、受控的源码范围内，不会被问答请求诱导读取主机上的其他文件。
 */
@Entity('kh_code_repository')
export class CodeRepositoryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ type: 'varchar', length: 160, unique: true })
  name: string;

  /** 创建人用户 ID；用于区分“我的代码库”和公共代码库。 */
  @Column({ name: 'created_by', type: 'varchar', length: 120, nullable: true })
  createdBy?: string | null;

  /** 是否对所有已登录用户公开；私有代码库仅创建人和系统管理员可见。 */
  @Column({ name: 'is_public', type: 'boolean', default: false })
  isPublic: boolean;

  @Column({ name: 'root_path', type: 'text' })
  rootPath: string;

  /** 远端地址只保存不含 HTTP 用户信息/Token 的规范化地址；本地默认库为空。 */
  @Column({ name: 'remote_url', type: 'text', nullable: true })
  remoteUrl?: string | null;

  @Column({ type: 'varchar', default: 'ready' })
  status: 'ready' | 'syncing' | 'failed';

  /** 审核状态：待审核 / 已通过 / 已驳回。 */
  @Column({
    name: 'review_status',
    type: 'varchar',
    length: 20,
    default: 'pending',
  })
  reviewStatus: CodeRepositoryReviewStatus;

  @Column({ name: 'review_comment', type: 'text', nullable: true })
  reviewComment?: string | null;

  @Column({ name: 'reviewed_by', type: 'varchar', length: 64, nullable: true })
  reviewedBy?: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamp', nullable: true })
  reviewedAt?: Date | null;

  /** 当前索引对应的源码快照版本；每次成功重建递增。 */
  @Column({ name: 'source_revision', type: 'int', default: 0 })
  sourceRevision: number;

  /** 如果代码库是 Git 工作区，可由同步任务写入 commit；未配置 Git 时为空。 */
  @Column({ name: 'commit_sha', type: 'varchar', length: 64, nullable: true })
  commitSha?: string | null;

  @Column({ name: 'branch_name', type: 'varchar', length: 160, nullable: true })
  branchName?: string | null;

  @Column({ name: 'file_count', type: 'int', default: 0 })
  fileCount: number;

  @Column({ name: 'sync_started_at', type: 'timestamp', nullable: true })
  syncStartedAt?: Date | null;

  /** 持久化的同步阶段与进度，供页面刷新后继续展示。 */
  @Column({ name: 'sync_stage', type: 'varchar', length: 120, nullable: true })
  syncStage?: string | null;

  @Column({ name: 'sync_progress', type: 'int', default: 0 })
  syncProgress: number;

  @Column({ name: 'sync_total_files', type: 'int', default: 0 })
  syncTotalFiles: number;

  @Column({ name: 'sync_processed_files', type: 'int', default: 0 })
  syncProcessedFiles: number;

  @Column({ name: 'last_synced_at', type: 'timestamp', nullable: true })
  lastSyncedAt?: Date | null;

  @Column({ name: 'last_error', type: 'text', nullable: true })
  lastError?: string | null;

  @Column({ name: 'symbol_count', type: 'int', default: 0 })
  symbolCount: number;

  /** 同步时从多来源候选聚合出的仓库级业务词典；JSON 内含来源、证据和置信度。 */
  @Column({
    name: 'business_glossary',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  businessGlossary: StoredCodeGlossaryEntry[];

  @Column({ name: 'glossary_updated_at', type: 'timestamp', nullable: true })
  glossaryUpdatedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}

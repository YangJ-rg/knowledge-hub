import {
  Column,
  CreateDateColumn,
  DeleteDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';

@Entity('kh_evaluation_case')
@Unique('uq_kh_evaluation_case_experiment_key', ['experimentId', 'caseKey'])
@Index('idx_kh_evaluation_case_experiment_enabled', ['experimentId', 'enabled'])
export class EvaluationCaseEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'experiment_id', type: 'uuid' })
  experimentId: string;

  /** 实验内稳定、人工可读的用例编号。 */
  @Column({ name: 'case_key', type: 'varchar', length: 160 })
  caseKey: string;

  /** 直接传给 DocumentAskService.ask() 的输入，如 query、mode、topK。 */
  @Column({ type: 'jsonb' })
  input: Record<string, unknown>;

  /** 黄金标签：referenceAnswer、answerTerms、documentTitles、refusal、direct。 */
  @Column({ name: 'expected_output', type: 'jsonb' })
  expectedOutput: Record<string, unknown>;

  /** category、risk、tags、remark 等只用于组织、筛选与审计，不参与问答。 */
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" })
  metadata: Record<string, unknown>;

  @Column({ type: 'boolean', default: true })
  enabled: boolean;

  @Column({ name: 'langfuse_item_id', type: 'varchar', nullable: true })
  langfuseItemId?: string | null;

  /** 内容摘要用于同步日志和判断本地数据是否改变。 */
  @Column({ name: 'content_hash', type: 'varchar', length: 64, nullable: true })
  contentHash?: string | null;

  /** 最近一次成功写入 Langfuse 的内容摘要；与 contentHash 不同即表示本地有待同步变更。 */
  @Column({
    name: 'last_synced_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  lastSyncedHash?: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;

  /** 软删除保留远端清理所需的 item ID，也不破坏历史 run item。 */
  @DeleteDateColumn({ name: 'deleted_at', type: 'timestamp', nullable: true })
  deletedAt?: Date | null;
}

import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/** 代码问答证据审计表：保存可追溯定位信息，避免把源码只埋在消息 JSON 中。 */
@Entity('kh_code_evidence')
@Index('idx_kh_code_evidence_qa', ['qaRecordId'])
export class CodeEvidenceEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'qa_record_id', type: 'uuid' })
  qaRecordId: string;

  @Column({ name: 'repository_id', type: 'uuid' })
  repositoryId: string;

  @Column({ name: 'source_revision', type: 'int', default: 0 })
  sourceRevision: number;

  @Column({ name: 'commit_sha', type: 'varchar', length: 64, nullable: true })
  commitSha?: string | null;

  @Column({ name: 'relative_path', type: 'text' })
  relativePath: string;

  @Column({ type: 'varchar', length: 20 })
  language: string;

  @Column({ name: 'symbol_kind', type: 'varchar', length: 40 })
  symbolKind: string;

  @Column({ name: 'qualified_name', type: 'varchar', length: 400 })
  qualifiedName: string;

  @Column({ name: 'start_line', type: 'int' })
  startLine: number;

  @Column({ name: 'end_line', type: 'int' })
  endLine: number;

  @Column({ type: 'text' })
  signature: string;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'double precision', default: 0 })
  score: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

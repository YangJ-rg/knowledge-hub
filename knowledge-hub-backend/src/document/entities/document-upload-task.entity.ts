import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { bigintTransformer } from '../../common/transformers/bigint.transformer';

export type DocumentUploadTaskStatus =
  'uploading' | 'parsing' | 'saving' | 'success' | 'failed' | 'superseded';

@Entity('kh_document_upload_task')
@Index('idx_kh_document_upload_task_user_created', ['userId', 'createdAt'])
@Index('idx_kh_document_upload_task_status_updated', ['status', 'updatedAt'])
export class DocumentUploadTaskEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'user_id', type: 'varchar' })
  userId: string;

  @Column({ name: 'file_name', type: 'varchar', length: 500 })
  fileName: string;

  @Column({ name: 'file_size', type: 'int' })
  fileSize: number;

  @Column({ name: 'content_type', type: 'varchar', nullable: true })
  contentType?: string | null;

  @Column({ type: 'varchar' })
  status: DocumentUploadTaskStatus;

  @Column({ type: 'smallint', default: 0 })
  progress: number;

  @Column({
    name: 'document_id',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  documentId?: string | null;

  @Column({ name: 'error_message', type: 'text', nullable: true })
  errorMessage?: string | null;

  @Column({ name: 'started_at', type: 'timestamp', nullable: true })
  startedAt?: Date | null;

  @Column({ name: 'finished_at', type: 'timestamp', nullable: true })
  finishedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;
}

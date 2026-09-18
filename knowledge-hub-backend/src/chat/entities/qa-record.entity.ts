import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type {
  AnswerCitation,
  AskDocumentResponse,
} from '../../retrieval/types/answer.types';
import { ChatSessionEntity } from './chat-session.entity';

@Entity('kh_qa_record')
export class QaRecordEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'session_id', type: 'bigint' })
  sessionId: string;

  @ManyToOne(() => ChatSessionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session: ChatSessionEntity;

  @Column({ type: 'text' })
  question: string;

  @Column({ type: 'text' })
  answer: string;

  @Column({ type: 'jsonb', nullable: true })
  citations?: AnswerCitation[] | null;

  @Column({ type: 'varchar', nullable: true })
  confidence?: string | null;

  @Column({ name: 'insufficient_evidence', type: 'boolean', default: false })
  insufficientEvidence: boolean;

  @Column({ type: 'jsonb', nullable: true })
  retrieval?: AskDocumentResponse['retrieval'] | null;

  @Column({ type: 'jsonb', nullable: true })
  llm?: AskDocumentResponse['llm'] | null;

  @Column({ name: 'langfuse_trace_id', type: 'varchar', nullable: true })
  langfuseTraceId?: string | null;

  @Column({ name: 'feedback_rating', type: 'smallint', nullable: true })
  feedbackRating?: number | null;

  @Column({ name: 'feedback_comment', type: 'text', nullable: true })
  feedbackComment?: string | null;

  @Column({ name: 'feedback_created_at', type: 'timestamp', nullable: true })
  feedbackCreatedAt?: Date | null;

  @Column({ name: 'review_status', type: 'varchar', default: 'not_required' })
  reviewStatus: QaReviewStatus;

  @Column({ name: 'review_comment', type: 'text', nullable: true })
  reviewComment?: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamp', nullable: true })
  reviewedAt?: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

export type QaReviewStatus =
  'not_required' | 'queued' | 'approved' | 'rejected';

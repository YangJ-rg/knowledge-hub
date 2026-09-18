import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
} from 'typeorm';
import { ChatSessionEntity } from './chat-session.entity';

export interface ChatStructuredContext {
  conversationGoal?: string | null;
  confirmedFacts: string[];
  decisions: string[];
  constraints: string[];
  userCorrections: string[];
  assistantCommitments: string[];
  openQuestions: string[];
  referencedEntities: string[];
}

@Entity('kh_chat_context_snapshot')
@Unique('uq_kh_chat_context_snapshot_session_version', ['sessionId', 'version'])
@Index('idx_kh_chat_context_snapshot_session_created', [
  'sessionId',
  'createdAt',
])
export class ChatContextSnapshotEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'session_id', type: 'bigint' })
  sessionId: string;

  @ManyToOne(() => ChatSessionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session: ChatSessionEntity;

  @Column({ type: 'int' })
  version: number;

  @Column({ name: 'summary_text', type: 'text' })
  summaryText: string;

  @Column({ name: 'structured_context', type: 'jsonb' })
  structuredContext: ChatStructuredContext;

  @Column({ name: 'covered_through_sequence', type: 'int' })
  coveredThroughSequence: number;

  @Column({ name: 'source_message_count', type: 'int' })
  sourceMessageCount: number;

  @Column({ name: 'source_token_count', type: 'int' })
  sourceTokenCount: number;

  @Column({ name: 'summary_token_count', type: 'int' })
  summaryTokenCount: number;

  @Column({ type: 'varchar', nullable: true })
  model?: string | null;

  @Column({ name: 'prompt_version', type: 'int', default: 1 })
  promptVersion: number;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

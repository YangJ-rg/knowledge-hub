import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import type {
  AnswerCitation,
  AskDocumentResponse,
} from '../../retrieval/types/answer.types';
import { ChatSessionEntity } from './chat-session.entity';

export enum ChatMessageRole {
  User = 'user',
  Assistant = 'assistant',
}

@Entity('kh_chat_message')
@Index('uq_kh_chat_message_session_sequence', ['sessionId', 'sequenceNo'], {
  unique: true,
})
export class ChatMessageEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'session_id', type: 'bigint' })
  sessionId: string;

  @Column({ name: 'sequence_no', type: 'int' })
  sequenceNo: number;

  @Column({ name: 'turn_id', type: 'uuid', nullable: true })
  turnId?: string | null;

  @ManyToOne(() => ChatSessionEntity, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'session_id' })
  session: ChatSessionEntity;

  @Column({ type: 'varchar' })
  role: ChatMessageRole;

  @Column({ type: 'text' })
  content: string;

  @Column({ type: 'jsonb', nullable: true })
  citations?: AnswerCitation[] | null;

  @Column({ type: 'jsonb', nullable: true })
  retrieval?: AskDocumentResponse['retrieval'] | null;

  @Column({ type: 'jsonb', nullable: true })
  metadata?: Record<string, unknown> | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

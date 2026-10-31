import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { IntentPlan, IntentResult } from '../intent.types';
import type { AskDocumentDto } from '../../retrieval/dto/ask-document.dto';

@Entity('kh_intent_run')
export class IntentRunEntity {
  @PrimaryColumn('uuid') id: string;
  @Column({ name: 'user_id', type: 'varchar' }) userId: string;
  @Column({ name: 'session_id', type: 'varchar', nullable: true }) sessionId:
    string | null;
  @Column({ name: 'pending_question_id', type: 'varchar', nullable: true })
  pendingQuestionId: string | null;
  @Column({ type: 'varchar' }) status: string;
  @Column({ type: 'jsonb' }) plan: IntentPlan;
  @Column({ type: 'jsonb' }) request: AskDocumentDto;
  @Column({ type: 'jsonb', default: {} }) results: Record<string, IntentResult>;
  @Column({ name: 'waiting_request_id', type: 'varchar', nullable: true })
  waitingRequestId: string | null;
  @Column({ type: 'jsonb', default: {} })
  budget: import('../intent.types').IntentBudget;
  @Column({ type: 'text', nullable: true }) error: string | null;
  @CreateDateColumn({ name: 'created_at' }) createdAt: Date;
  @UpdateDateColumn({ name: 'updated_at' }) updatedAt: Date;
}

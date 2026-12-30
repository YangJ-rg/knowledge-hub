export type ShortTermMemoryType =
  'entity' | 'constraint' | 'decision' | 'task' | 'correction' | 'fact';

export interface ShortTermMemoryItem {
  key: string;
  type: ShortTermMemoryType;
  content: string;
  keywords: string[];
  importance: number;
  confidence: number;
  sourceTurnId?: string;
  sourceMessageIds: string[];
  explicit?: boolean;
  sourceSequence: number;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  lastAccessedAt?: string;
}

export interface ShortTermMemoryRetrievalItem {
  memory: ShortTermMemoryItem;
  score: number;
  matchedTerms: string[];
}

export interface ShortTermMemoryExtractionInput {
  sessionId: string;
  userId?: string | null;
  question: string;
  answer: string;
  turnId?: string;
  sourceMessageIds?: string[];
  explicit?: boolean;
  sourceSequence?: number;
}

export interface ShortTermMemoryOperation {
  action: 'upsert' | 'delete' | 'clear';
  key?: string;
  type?: ShortTermMemoryType;
  content?: string;
  keywords?: string[];
  importance?: number;
  confidence?: number;
}

export interface StoredShortTermMemoryItem extends ShortTermMemoryItem {
  expiresAtMs: number;
  updatedAtMs: number;
  lastAccessedAtMs?: number;
}

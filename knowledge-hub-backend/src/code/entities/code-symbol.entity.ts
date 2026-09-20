import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * 代码检索的最小证据单元。
 *
 * content 只保存符号所在的有限源码片段，而不是整份仓库副本；回答展示和模型上下文都从该片段取证。
 */
@Entity('kh_code_symbol')
@Index('idx_kh_code_symbol_repository_path', ['repositoryId', 'relativePath'])
@Index('idx_kh_code_symbol_repository_name', ['repositoryId', 'name'])
export class CodeSymbolEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'repository_id', type: 'uuid' })
  repositoryId: string;

  @Column({ name: 'relative_path', type: 'text' })
  relativePath: string;

  @Column({ type: 'varchar', length: 20 })
  language: 'java' | 'typescript' | 'javascript' | 'vue' | 'react';

  @Column({ name: 'symbol_kind', type: 'varchar', length: 40 })
  symbolKind: 'class' | 'function' | 'method' | 'component' | 'endpoint';

  @Column({ type: 'varchar', length: 240 })
  name: string;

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

  /** 原始 import 文本用于解释跨文件调用为何被推断出来。 */
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  imports: string[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;
}

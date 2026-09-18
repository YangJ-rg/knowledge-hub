import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/** 静态分析推断出的符号调用边；不会声称其等价于运行时真实调用。 */
@Entity('kh_code_relation')
@Index('idx_kh_code_relation_from', ['repositoryId', 'fromSymbolId'])
@Index('idx_kh_code_relation_to', ['repositoryId', 'toSymbolId'])
export class CodeRelationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'repository_id', type: 'uuid' })
  repositoryId: string;

  @Column({ name: 'from_symbol_id', type: 'uuid' })
  fromSymbolId: string;

  @Column({ name: 'to_symbol_id', type: 'uuid' })
  toSymbolId: string;

  @Column({ name: 'relation_type', type: 'varchar', default: 'calls' })
  relationType: 'calls' | 'event' | 'renders';

  /** exact 表示同文件可定位调用；inferred 表示按名称/导入推断，前端需要明确标识。 */
  @Column({ type: 'varchar', default: 'inferred' })
  confidence: 'exact' | 'inferred';
}

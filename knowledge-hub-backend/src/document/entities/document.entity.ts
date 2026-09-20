import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { bigintTransformer } from '../../common/transformers/bigint.transformer';

/** 文档状态 */
export enum DocumentStatus {
  /** 草稿 */
  Draft = 0,
  /** 已发布 */
  Published = 1,
  /** 已归档：不会作为知识被检索 */
  Archived = 2,
}

export type DocumentReviewStatus = 'pending' | 'approved' | 'rejected';

/** 文档元数据（PostgreSQL kh_document） */
@Entity('kh_document')
export class DocumentEntity {
  /** 雪花 ID */
  @PrimaryColumn({ type: 'bigint', transformer: bigintTransformer })
  id: string;

  /** 标题 */
  @Column({ type: 'varchar' })
  title: string;

  /** MongoDB document_content._id */
  @Column({ name: 'content_id', type: 'varchar', unique: true })
  contentId: string;

  /** 摘要 */
  @Column({ type: 'varchar', nullable: true })
  summary?: string | null;

  /** 分类 ID */
  @Column({
    name: 'category_id',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  categoryId?: string | null;

  /** 团队 ID */
  @Column({
    name: 'team_id',
    type: 'bigint',
    nullable: true,
    transformer: bigintTransformer,
  })
  teamId?: string | null;

  /** 作者 ID */
  @Column({
    name: 'author_id',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  authorId?: string | null;

  /** 封面图 URL */
  @Column({ name: 'cover_image', type: 'varchar', nullable: true })
  coverImage?: string | null;

  /** 标签（逗号分隔） */
  @Column({ type: 'varchar', nullable: true })
  tags?: string | null;

  /** 状态：0 草稿 / 1 已发布 / 2 已归档 */
  @Column({ type: 'smallint', default: DocumentStatus.Draft })
  status: DocumentStatus;

  /** 审核状态：待审核 / 已通过 / 已驳回。 */
  @Column({
    name: 'review_status',
    type: 'varchar',
    length: 20,
    default: 'pending',
  })
  reviewStatus: DocumentReviewStatus;

  @Column({ name: 'review_comment', type: 'text', nullable: true })
  reviewComment?: string | null;

  @Column({ name: 'reviewed_by', type: 'varchar', length: 64, nullable: true })
  reviewedBy?: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamp', nullable: true })
  reviewedAt?: Date | null;

  /** 备注 */
  @Column({ type: 'varchar', nullable: true })
  remark?: string | null;

  /** 浏览数 */
  @Column({ name: 'view_count', type: 'int', default: 0 })
  viewCount: number;

  /** 点赞数 */
  @Column({ name: 'like_count', type: 'int', default: 0 })
  likeCount: number;

  /** 评论数 */
  @Column({ name: 'comment_count', type: 'int', default: 0 })
  commentCount: number;

  /** 收藏数 */
  @Column({ name: 'favourite_count', type: 'int', default: 0 })
  favouriteCount: number;

  /** 字数 */
  @Column({ name: 'word_count', type: 'int', default: 0 })
  wordCount: number;

  /** 发布时间 */
  @Column({ name: 'publish_time', type: 'timestamp', nullable: true })
  publishTime?: Date | null;

  /** 是否公开 */
  @Column({ name: 'is_public', type: 'boolean', default: false })
  isPublic: boolean;

  /** RBAC 可见性：public / private；保留 isPublic 兼容旧客户端。 */
  @Column({ type: 'varchar', default: 'private' })
  visibility: string;

  /** 允许访问该文档的角色编码列表。 */
  @Column({
    name: 'allowed_role_codes',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  allowedRoleCodes: string[];

  /** 允许访问该文档的用户 ID 列表。 */
  @Column({
    name: 'allowed_user_ids',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  allowedUserIds: string[];

  /** 允许访问该文档的团队 ID 列表。 */
  @Column({
    name: 'allowed_team_ids',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  allowedTeamIds: string[];

  /** 权限配置版本，变化时触发下游索引同步。 */
  @Column({ name: 'permission_version', type: 'int', default: 1 })
  permissionVersion: number;

  /** 创建时间 */
  @CreateDateColumn({ name: 'created_at', type: 'timestamp' })
  createdAt: Date;

  /** 更新时间 */
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp' })
  updatedAt: Date;

  /** 创建人 ID */
  @Column({
    name: 'create_by',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  createBy?: string | null;

  /** 更新人 ID */
  @Column({
    name: 'update_by',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  updateBy?: string | null;

  /** 逻辑删除 */
  @Column({ type: 'boolean', default: false })
  deleted: boolean;
}

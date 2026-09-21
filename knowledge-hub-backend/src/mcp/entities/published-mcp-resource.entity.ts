import { Column, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

@Entity('kh_published_mcp_resource')
@Index('uq_kh_published_mcp_resource', ['appId', 'resourceType', 'resourceId'], { unique: true })
export class PublishedMcpResourceEntity {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column({ name: 'app_id', type: 'uuid' }) appId: string;
  @Column({ name: 'resource_type', length: 32, default: 'document' }) resourceType: 'document';
  @Column({ name: 'resource_id', type: 'varchar' }) resourceId: string;
  @Column({ default: true }) enabled: boolean;
}

import { Entity, PrimaryColumn } from 'typeorm';

@Entity('kh_role_permission')
export class RolePermissionEntity {
  @PrimaryColumn({ name: 'role_id', type: 'uuid' })
  roleId: string;

  @PrimaryColumn({ name: 'permission_id', type: 'uuid' })
  permissionId: string;
}

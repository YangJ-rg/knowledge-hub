import { MigrationInterface } from 'typeorm';

/**
 * Reserved migration timestamp. Administrator assignment must be an explicit
 * operator action through the rbac:grant-admin command.
 */
export class LegacyAdminBootstrapDisabled2026090200000 implements MigrationInterface {
  name = 'LegacyAdminBootstrapDisabled2026090200000';

  async up(): Promise<void> {}

  async down(): Promise<void> {}
}

import { Global, Module } from '@nestjs/common';
import { AuthorizationService } from './authorization.service';
import { RbacController } from './rbac.controller';
import { ModelConfigService } from './model-config.service';

@Global()
@Module({
  providers: [AuthorizationService, ModelConfigService],
  controllers: [RbacController],
  exports: [AuthorizationService, ModelConfigService],
})
export class RbacModule {}

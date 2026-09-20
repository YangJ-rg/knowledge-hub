import { Global, Module } from '@nestjs/common';
import { AgentSecurityController } from './agent-security.controller';
import { AgentSecurityService } from './agent-security.service';

@Global()
@Module({
  controllers: [AgentSecurityController],
  providers: [AgentSecurityService],
  exports: [AgentSecurityService],
})
export class AgentSecurityModule {}

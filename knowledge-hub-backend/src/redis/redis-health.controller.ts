import { Controller, Get } from '@nestjs/common';
import { RedisService } from './redis.service';
import { Public } from '../common/security/auth.decorator';

@Controller('health')
export class RedisHealthController {
  constructor(private readonly redis: RedisService) {}

  @Get('redis')
  @Public()
  redisHealth() {
    return this.redis.health();
  }
}

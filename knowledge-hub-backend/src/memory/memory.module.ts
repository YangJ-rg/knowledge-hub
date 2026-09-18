import { Module } from '@nestjs/common';
import { MemoryController } from './memory.controller';
import { MemoryService } from './memory.service';
import { ShortTermMemoryService } from './short-term-memory.service';
import { Mem0Service } from './mem0.service';

@Module({
  controllers: [MemoryController],
  providers: [MemoryService, ShortTermMemoryService, Mem0Service],
  exports: [MemoryService, ShortTermMemoryService, Mem0Service],
})
export class MemoryModule {}

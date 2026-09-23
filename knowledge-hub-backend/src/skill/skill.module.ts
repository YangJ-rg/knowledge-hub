import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DocumentModule } from '../document/document.module';
import { McpModule } from '../mcp/mcp.module';
import { SkillController } from './skill.controller';
import { SkillAuditEntity } from './entities/skill-audit.entity';
import { SkillEntity } from './entities/skill.entity';
import { SkillService } from './skill.service';
@Module({ imports: [TypeOrmModule.forFeature([SkillEntity, SkillAuditEntity]), DocumentModule, McpModule], controllers: [SkillController], providers: [SkillService], exports: [SkillService] })
export class SkillModule {}

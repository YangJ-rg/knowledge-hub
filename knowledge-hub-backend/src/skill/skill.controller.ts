import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import { SkillDto } from './dto/skill.dto';
import { SkillService } from './skill.service';

@Controller('skills')
export class SkillController {
  constructor(private readonly skills: SkillService) {}
  @Get() list(@CurrentUser() user: AuthenticatedUser) { return this.skills.list(user.id); }
  @Post() create(@Body() dto: SkillDto, @CurrentUser() user: AuthenticatedUser) { return this.skills.create(dto, user.id); }
  @Patch(':id') update(@Param('id') id: string, @Body() dto: SkillDto, @CurrentUser() user: AuthenticatedUser) { return this.skills.update(id, dto, user.id); }
  @Post(':id/publish') publish(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.skills.setStatus(id, 'published', user.id); }
  @Post(':id/pause') pause(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.skills.setStatus(id, 'paused', user.id); }
  @Post(':id/resolve') resolve(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.skills.resolve(id, user.id); }
  @Get(':id/audit-logs') audit(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) { return this.skills.listAudit(id, user.id); }
}

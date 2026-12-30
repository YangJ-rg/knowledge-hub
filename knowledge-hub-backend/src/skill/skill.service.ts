import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { DocumentService } from '../document/document.service';
import { McpServiceConfigService } from '../mcp/mcp-service-config.service';
import { SkillDto } from './dto/skill.dto';
import { SkillAuditEntity } from './entities/skill-audit.entity';
import { SkillEntity } from './entities/skill.entity';

@Injectable()
export class SkillService {
  constructor(
    @InjectRepository(SkillEntity) private readonly skills: Repository<SkillEntity>,
    @InjectRepository(SkillAuditEntity) private readonly audit: Repository<SkillAuditEntity>,
    private readonly documents: DocumentService,
    private readonly mcp: McpServiceConfigService,
  ) {}

  async list(userId: string) {
    const rows = await this.skills.find({ order: { updatedAt: 'DESC' } });
    return rows.filter((row) => this.canUse(row, userId));
  }

  async create(dto: SkillDto, userId: string) {
    await this.assertResources(dto, userId);
    const slug = dto.slug.trim();
    return this.skills.manager.transaction(async (manager) => {
      const skills = manager.getRepository(SkillEntity);
      const existing = await skills.findOne({ where: { ownerUserId: userId, slug } });
      if (existing) throw new BadRequestException('Skill 标识已存在');
      const saved = await skills.save(this.assign(skills.create({ ownerUserId: userId }), dto));
      await this.log(saved.id, userId, 'created', {}, manager.getRepository(SkillAuditEntity));
      return saved;
    });
  }

  async update(id: string, dto: SkillDto, userId: string) {
    return this.skills.manager.transaction(async (manager) => {
      const skills = manager.getRepository(SkillEntity);
      const row = await this.owner(id, userId, skills);
      await this.assertResources(dto, userId);
      this.assign(row, dto);
      row.version += 1;
      const saved = await skills.save(row);
      await this.log(
        saved.id, userId, 'updated', { version: saved.version },
        manager.getRepository(SkillAuditEntity),
      );
      return saved;
    });
  }

  async setStatus(id: string, status: 'published' | 'paused', userId: string) {
    return this.skills.manager.transaction(async (manager) => {
      const skills = manager.getRepository(SkillEntity);
      const row = await this.owner(id, userId, skills);
      row.status = status;
      const saved = await skills.save(row);
      await this.log(id, userId, status, {}, manager.getRepository(SkillAuditEntity));
      return saved;
    });
  }

  async resolve(id: string, userId: string) {
    const row = await this.skills.findOne({ where: { id } });
    if (!row || !this.canUse(row, userId) || row.status !== 'published')
      throw new ForbiddenException('无权调用该 Skill');
    // 运行时重新验证资源所有权与 ACL，配置本身不构成越权授权。
    for (const documentId of row.documentIds) await this.documents.findOne(documentId, false, userId);
    for (const tool of row.mcpTools) await this.mcp.assertAccessible(tool.serviceId, userId);
    await this.log(id, userId, 'resolved');
    return row;
  }

  async listAudit(id: string, userId: string) {
    await this.owner(id, userId);
    return this.audit.find({ where: { skillId: id }, order: { createdAt: 'DESC' }, take: 100 });
  }

  private assign(row: SkillEntity, dto: SkillDto) {
    Object.assign(row, {
      name: dto.name.trim(), slug: dto.slug.trim(), description: dto.description?.trim() || null,
      instructions: dto.instructions.trim(), documentIds: [...new Set(dto.documentIds)],
      mcpTools: dto.mcpTools ?? [], memoryPolicy: { enabled: false, read: false, write: false, ...(dto.memoryPolicy ?? {}) },
      outputPolicy: { format: 'text', citationsRequired: true, ...(dto.outputPolicy ?? {}) },
      visibility: dto.visibility ?? 'private', allowedUserIds: [...new Set(dto.allowedUserIds ?? [])],
    });
    return row;
  }

  private async assertResources(dto: SkillDto, userId: string) {
    for (const id of [...new Set(dto.documentIds)]) await this.documents.findOne(id, false, userId);
    for (const binding of dto.mcpTools ?? []) {
      const service = await this.mcp.assertAccessible(binding.serviceId, userId);
      if (!service.enabled || !service.trusted || (service.blockedTools ?? []).includes(binding.toolName) || ((service.allowedTools ?? []).length > 0 && !service.allowedTools.includes(binding.toolName)))
        throw new BadRequestException(`MCP 工具 ${binding.toolName} 不在服务允许范围内`);
    }
  }

  private canUse(row: SkillEntity, userId: string) { return row.ownerUserId === userId || row.visibility === 'public' || (row.visibility === 'restricted' && row.allowedUserIds.includes(userId)); }
  private async owner(id: string, userId: string, skills = this.skills) { const row = await skills.findOne({ where: { id } }); if (!row) throw new NotFoundException('Skill 不存在'); if (row.ownerUserId !== userId) throw new ForbiddenException('无权管理该 Skill'); return row; }
  private async log(
    skillId: string,
    userId: string,
    action: string,
    detail: Record<string, unknown> = {},
    audit = this.audit,
  ) {
    await audit.save(audit.create({ skillId, userId, action, detail }));
  }
}

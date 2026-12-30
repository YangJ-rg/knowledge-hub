import { ForbiddenException } from '@nestjs/common';
import { getMetadataArgsStorage, Repository } from 'typeorm';
import { DocumentService } from '../document/document.service';
import { McpServiceConfigService } from '../mcp/mcp-service-config.service';
import { SkillDto } from './dto/skill.dto';
import { SkillAuditEntity } from './entities/skill-audit.entity';
import { SkillEntity } from './entities/skill.entity';
import { SkillService } from './skill.service';

describe('Skill audit writes', () => {
  const owner = 'demo-owner';
  const skillId = 'demo-skill';
  const dto: SkillDto = {
    name: 'Demo skill',
    slug: 'demo-skill',
    instructions: 'Use the synthetic document.',
    documentIds: ['demo-document'],
  };
  const auditError = new Error('Synthetic audit write failure');

  function setup(initial?: Partial<SkillEntity>) {
    let committed = initial ? { ...initial } : undefined;
    let pending: Partial<SkillEntity> | undefined;
    const transactionalSkills = {
      findOne: jest.fn(async () => pending ? { ...pending } : null),
      create: jest.fn((input: Partial<SkillEntity>) => input),
      save: jest.fn(async (row: Partial<SkillEntity>) => {
        pending = { id: skillId, status: 'draft', version: 1, ...row };
        return pending;
      }),
    };
    const transactionalAudit = {
      create: jest.fn((input: Partial<SkillAuditEntity>) => input),
      save: jest.fn(async (row: Partial<SkillAuditEntity>) => row),
    };
    const manager = {
      getRepository: jest.fn((entity) => {
        if (entity === SkillEntity) return transactionalSkills;
        if (entity === SkillAuditEntity) return transactionalAudit;
        throw new Error('Unexpected transaction repository');
      }),
    };
    const transaction = jest.fn(async (work: (tx: typeof manager) => Promise<unknown>) => {
      pending = committed ? { ...committed } : undefined;
      try {
        const result = await work(manager);
        committed = pending;
        return result;
      } finally {
        pending = undefined;
      }
    });
    const skills = {
      manager: { transaction },
      findOne: jest.fn(async () => committed),
      save: jest.fn(),
    };
    const audit = {
      create: jest.fn((input: Partial<SkillAuditEntity>) => input),
      save: jest.fn(async (row: Partial<SkillAuditEntity>) => row),
    };
    const documents = { findOne: jest.fn() };
    const mcp = { assertAccessible: jest.fn() };
    const service = new SkillService(
      skills as unknown as Repository<SkillEntity>,
      audit as unknown as Repository<SkillAuditEntity>,
      documents as unknown as DocumentService,
      mcp as unknown as McpServiceConfigService,
    );
    return {
      service, transaction, transactionalSkills, transactionalAudit, skills, audit,
      documents, mcp, committed: () => committed,
    };
  }

  const existing = (status: SkillEntity['status']): Partial<SkillEntity> => ({
    id: skillId, ownerUserId: owner, slug: dto.slug, status, version: 1,
    visibility: 'private', documentIds: ['demo-document'],
    mcpTools: [{ serviceId: 'demo-service', toolName: 'demo_tool' }],
  });

  it('maps the audit property to the existing migration column', () => {
    const column = getMetadataArgsStorage().columns.find(
      ({ target, propertyName }) => target === SkillAuditEntity && propertyName === 'queryPreview',
    );
    expect(column?.options).toMatchObject({ name: 'query_preview', nullable: true, length: 160 });
  });

  it('creates the draft and its audit with the same transaction manager', async () => {
    const fixture = setup();
    await expect(fixture.service.create(dto, owner)).resolves.toMatchObject({
      id: skillId, ownerUserId: owner, status: 'draft', version: 1,
    });
    expect(fixture.transaction).toHaveBeenCalledTimes(1);
    expect(fixture.transactionalAudit.save).toHaveBeenCalledWith(
      expect.objectContaining({ skillId, userId: owner, action: 'created' }),
    );
    expect(fixture.skills.save).not.toHaveBeenCalled();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('does not commit a draft if the audit write fails', async () => {
    const fixture = setup();
    fixture.transactionalAudit.save.mockRejectedValueOnce(auditError);
    await expect(fixture.service.create(dto, owner)).rejects.toBe(auditError);
    expect(fixture.transactionalSkills.save).toHaveBeenCalledTimes(1);
    expect(fixture.committed()).toBeUndefined();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('publishes an existing draft without changing its ID or version', async () => {
    const fixture = setup(existing('draft'));
    await expect(fixture.service.setStatus(skillId, 'published', owner)).resolves.toMatchObject({
      id: skillId, status: 'published', version: 1,
    });
    expect(fixture.transactionalAudit.save).toHaveBeenCalledWith(
      expect.objectContaining({ skillId, userId: owner, action: 'published' }),
    );
    expect(fixture.skills.findOne).not.toHaveBeenCalled();
    expect(fixture.skills.save).not.toHaveBeenCalled();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('preserves draft status and ownership if the publish audit fails', async () => {
    const before = existing('draft');
    const fixture = setup(before);
    fixture.transactionalAudit.save.mockRejectedValueOnce(auditError);
    await expect(fixture.service.setStatus(skillId, 'published', owner)).rejects.toBe(auditError);
    expect(fixture.transactionalSkills.save).toHaveBeenCalledTimes(1);
    expect(fixture.committed()).toEqual(before);
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('resolves a previously published record without a new create or publish', async () => {
    const fixture = setup(existing('published'));
    await expect(fixture.service.resolve(skillId, owner)).resolves.toMatchObject({
      id: skillId, status: 'published', version: 1,
    });
    expect(fixture.documents.findOne).toHaveBeenCalledWith('demo-document', false, owner);
    expect(fixture.mcp.assertAccessible).toHaveBeenCalledWith('demo-service', owner);
    expect(fixture.audit.save).toHaveBeenCalledTimes(1);
    expect(fixture.audit.save).toHaveBeenCalledWith(
      expect.objectContaining({ skillId, userId: owner, action: 'resolved' }),
    );
    expect(fixture.transaction).not.toHaveBeenCalled();
  });

  it('rolls back an edit if its audit fails and advances only once on retry', async () => {
    const before = {
      ...existing('published'),
      name: 'Original skill',
      instructions: 'Original instructions',
    };
    const fixture = setup(before);
    const edited = { ...dto, instructions: 'Updated instructions' };
    fixture.transactionalAudit.save.mockRejectedValueOnce(auditError);

    await expect(fixture.service.update(skillId, edited, owner)).rejects.toBe(auditError);
    expect(fixture.committed()).toEqual(before);

    await expect(fixture.service.update(skillId, edited, owner)).resolves.toMatchObject({
      id: skillId, status: 'published', version: 2, instructions: edited.instructions,
    });
    expect(fixture.transaction).toHaveBeenCalledTimes(2);
    expect(fixture.transactionalAudit.save).toHaveBeenCalledTimes(2);
    for (const [audit] of fixture.transactionalAudit.save.mock.calls) {
      expect(audit).toMatchObject({
        skillId, userId: owner, action: 'updated', detail: { version: 2 },
      });
    }
    expect(fixture.documents.findOne).toHaveBeenCalledTimes(2);
    expect(fixture.documents.findOne).toHaveBeenCalledWith('demo-document', false, owner);
    expect(fixture.skills.findOne).not.toHaveBeenCalled();
    expect(fixture.skills.save).not.toHaveBeenCalled();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('does not edit when the caller lacks ownership or resource access', async () => {
    const before = existing('published');
    const fixture = setup(before);
    await expect(fixture.service.update(skillId, dto, 'other-user')).rejects.toBeInstanceOf(ForbiddenException);
    expect(fixture.documents.findOne).not.toHaveBeenCalled();

    const denied = new ForbiddenException('Synthetic revoked document');
    fixture.documents.findOne.mockRejectedValueOnce(denied);
    await expect(fixture.service.update(skillId, dto, owner)).rejects.toBe(denied);
    expect(fixture.committed()).toEqual(before);
    expect(fixture.transactionalSkills.save).not.toHaveBeenCalled();
    expect(fixture.transactionalAudit.save).not.toHaveBeenCalled();
  });

  it('denies another account publish and private resolve without writing', async () => {
    const fixture = setup(existing('published'));
    await expect(fixture.service.setStatus(skillId, 'published', 'other-user')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(fixture.service.resolve(skillId, 'other-user')).rejects.toBeInstanceOf(ForbiddenException);
    expect(fixture.transactionalSkills.save).not.toHaveBeenCalled();
    expect(fixture.transactionalAudit.save).not.toHaveBeenCalled();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });

  it('does not return a resolved skill when its retained document access is revoked', async () => {
    const fixture = setup(existing('published'));
    const denied = new ForbiddenException('Synthetic revoked document');
    fixture.documents.findOne.mockRejectedValueOnce(denied);
    await expect(fixture.service.resolve(skillId, owner)).rejects.toBe(denied);
    expect(fixture.mcp.assertAccessible).not.toHaveBeenCalled();
    expect(fixture.audit.save).not.toHaveBeenCalled();
  });
});

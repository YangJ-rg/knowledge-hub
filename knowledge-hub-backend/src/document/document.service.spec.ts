import { DocumentPipelinePublisher } from '../mq/document-pipeline.publisher';
import { RustfsService } from '../storage/rustfs.service';
import { DocumentService } from './document.service';
import { DocumentStatus } from './entities/document.entity';
import { FileParserService } from './parser/file-parser.service';

describe('DocumentService', () => {
  it('returns only active pending documents for the header notification', async () => {
    const em = {
      count: jest.fn().mockResolvedValue(3),
      find: jest
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'doc-1',
            title: '退款流程',
            updatedAt: new Date('2026-09-22T09:00:00.000Z'),
            createBy: 'user-1',
          },
        ])
        .mockResolvedValueOnce([{ id: 'user-1', username: 'zhangsan' }]),
    };
    const service = new DocumentService(
      em as never,
      {} as never,
      {} as FileParserService,
      {} as RustfsService,
      {} as DocumentPipelinePublisher,
      {} as never,
    );

    await expect(service.pendingReviewNotification()).resolves.toEqual({
      pendingCount: 3,
      items: [
        expect.objectContaining({
          id: 'doc-1',
          title: '退款流程',
          submitterUsername: 'zhangsan',
        }),
      ],
    });
    expect(em.count).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        where: { deleted: false, reviewStatus: 'pending' },
      }),
    );
  });

  it('creates a persistent upload task before file transfer', async () => {
    const em = {
      create: jest.fn((_entity, value) => value),
      save: jest.fn(async (value) => value),
    };
    const service = new DocumentService(
      em as never,
      {} as never,
      {} as FileParserService,
      {} as RustfsService,
      {} as DocumentPipelinePublisher,
      {} as never,
    );

    const result = await service.createUploadTask({
      fileName: '季度报告.pdf',
      fileSize: 1024,
      contentType: 'application/pdf',
      userId: '10001',
    });

    expect(result).toEqual(
      expect.objectContaining({
        fileName: '季度报告.pdf',
        fileSize: 1024,
        userId: '10001',
        status: 'uploading',
        progress: 15,
      }),
    );
  });

  it.each(['upload', 'recovery', 'lost lease'])(
    'tracks parsing and atomic completion on %s',
    async (scenario) => {
      const task = {
        id: 'task-1',
        userId: '10001',
        fileName: '制度.txt',
        fileSize: 12,
        status: 'uploading',
        progress: 15,
        documentId: null,
        errorMessage: null,
        finishedAt: null,
      };
      const taskStatuses: string[] = [];
      const saved = jest.fn(async (value: unknown) => value);
      const file = Buffer.from('hello world!');
      const tx = {
        save: saved,
        update: jest.fn(
          async (
            _entity: unknown,
            _where: unknown,
            values: Partial<typeof task>,
          ) => {
            taskStatuses.push(values.status!);
            Object.assign(task, values);
            return { affected: 1 };
          },
        ),
        query: jest.fn(async (sql: string) =>
          sql.includes('released') && scenario === 'lost lease'
            ? []
            : [{ task_id: task.id }],
        ),
      };
      const em = {
        findOne: jest.fn().mockResolvedValue(task),
        create: jest.fn((_entity, value) => value),
        transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
          fn(tx),
        ),
        query: jest.fn(async (sql: string) => {
          if (sql.includes('claimed'))
            return [
              {
                task_id: task.id,
                meta: { createBy: '10001' },
                payload: file,
                retries: 1,
              },
            ];
          if (sql.includes('changed')) taskStatuses.push('saving');
          return [{ id: task.id }];
        }),
      };
      const contentModel = {
        create: jest.fn().mockResolvedValue({ _id: 'content-1' }),
        deleteOne: jest.fn(),
      };
      const fileParserService = {
        isSupported: jest.fn().mockReturnValue(true),
        supportedList: jest.fn().mockReturnValue('txt'),
        parseDetailed: jest.fn().mockResolvedValue({
          markdown: '制度正文内容',
          provider: 'builtin',
          meta: { blockStats: { text: 1 } },
          blocks: [],
          assets: [],
        }),
      };
      const rustfs = {
        isEnabled: jest.fn().mockReturnValue(false),
      };
      const classificationService = {
        classify: jest.fn().mockReturnValue({ id: '1', label: '制度规范' }),
      };
      const service = new DocumentService(
        em as never,
        contentModel as never,
        fileParserService as never,
        rustfs as never,
        {} as DocumentPipelinePublisher,
        classificationService as never,
      );

      if (scenario === 'recovery') {
        task.status = 'parsing';
        await service['recoverUploads']();
        expect(fileParserService.parseDetailed).toHaveBeenCalledWith(
          expect.objectContaining({ buffer: file }),
        );
        expect(taskStatuses).toEqual(['saving', 'success']);
        expect(saved).toHaveBeenCalledTimes(1);
        return;
      }
      const upload = service.uploadAndCreateDocument(
        {
          originalname: '制度.txt',
          mimetype: 'text/plain',
          size: 12,
          buffer: Buffer.from('hello world!'),
        },
        { uploadTaskId: 'task-1', createBy: '10001' },
      );

      if (scenario === 'lost lease') {
        await expect(upload).rejects.toThrow('接管');
        expect(saved).not.toHaveBeenCalled();
        expect(contentModel.deleteOne).toHaveBeenCalled();
        return;
      }
      const result = await upload;
      expect(taskStatuses).toEqual(['parsing', 'saving', 'success']);
      expect(task.documentId).toBe(result.documentId);
      expect(task.progress).toBe(100);
      expect(task.finishedAt).toBeInstanceOf(Date);
    },
  );

  it('resets a failed upload task for a newly selected file', async () => {
    const task = {
      id: 'task-1',
      userId: '10001',
      fileName: '旧文件.pdf',
      fileSize: 10,
      contentType: 'application/pdf',
      status: 'failed',
      progress: 100,
      documentId: null,
      errorMessage: '解析失败',
      startedAt: new Date(0),
      finishedAt: new Date(),
    };
    const em = {
      findOne: jest.fn().mockResolvedValue(task),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = new DocumentService(
      em as never,
      {} as never,
      {} as FileParserService,
      {} as RustfsService,
      {} as DocumentPipelinePublisher,
      {} as never,
    );

    const result = await service.retryUploadTask('task-1', {
      fileName: '修正版.pdf',
      fileSize: 20,
      contentType: 'application/pdf',
      userId: '10001',
    });

    expect(result).toEqual(
      expect.objectContaining({
        fileName: '修正版.pdf',
        fileSize: 20,
        status: 'uploading',
        progress: 15,
        errorMessage: null,
        finishedAt: null,
      }),
    );
  });

  it('deletes a failed upload task owned by the current user', async () => {
    const task = { id: 'task-1', userId: '10001', status: 'failed' };
    const em = {
      findOne: jest.fn().mockResolvedValue(task),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    const service = new DocumentService(
      em as never,
      {} as never,
      {} as FileParserService,
      {} as RustfsService,
      {} as DocumentPipelinePublisher,
      {} as never,
    );

    await expect(service.removeUploadTask('task-1', '10001')).resolves.toEqual({
      id: 'task-1',
      deleted: true,
    });
    expect(em.delete).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining(task));
  });

  it('updates parser artifacts in Mongo and triggers rebuild for published docs', async () => {
    const doc = {
      id: 'doc-1',
      contentId: 'content-1',
      title: '旧标题',
      status: DocumentStatus.Published,
      wordCount: 2,
      isPublic: true,
      createBy: 'u1',
      authorId: 'u1',
    };
    const em = {
      findOne: jest.fn().mockResolvedValue(doc),
      save: jest.fn(async (value) => value),
    };
    const contentModel = {
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ content: '正文' }),
      }),
    };
    const pipelinePublisher = {
      afterPublish: jest.fn().mockResolvedValue('run-1'),
      afterUnpublish: jest.fn(),
    };
    const service = new DocumentService(
      em as never,
      contentModel as never,
      {} as FileParserService,
      {} as RustfsService,
      pipelinePublisher as unknown as DocumentPipelinePublisher,
      {} as never,
    );

    const result = await service.update(
      'doc-1',
      {
        parseProvider: 'mineru',
        parseMeta: { parser: 'mineru' },
        parseBlocks: [{ type: 'text', content: '正文' }],
        parseAssets: [{ type: 'image', url: 's3://image.png' }],
      },
      'u1',
    );

    expect(contentModel.updateOne).toHaveBeenCalledWith(
      { _id: 'content-1', deleted: false },
      {
        $set: {
          parseProvider: 'mineru',
          parseMeta: { parser: 'mineru' },
          parseBlocks: [{ type: 'text', content: '正文' }],
          parseAssets: [{ type: 'image', url: 's3://image.png' }],
        },
        $inc: { version: 1 },
      },
    );
    expect(pipelinePublisher.afterPublish).toHaveBeenCalledWith(doc);
    expect(result).toEqual(expect.objectContaining({ pipelineRunId: 'run-1' }));
  });
});

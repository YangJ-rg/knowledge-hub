import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MongooseModule } from '@nestjs/mongoose';
import { DocumentService } from './document.service';
import { DocumentController } from './document.controller';
import { MqModule } from '../mq/mq.module';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { StorageModule } from '../storage/storage.module';
import {
  DocumentContent,
  DocumentContentSchema,
} from './schemas/document-content.schema';
import { FileParserService } from './parser/file-parser.service';
import { MineruParserService } from './parser/mineru-parser.service';
import { ImageParserService } from './parser/image-parser.service';
import { DocumentClassificationService } from './classification/document-classification.service';

@Module({
  imports: [
    StorageModule,
    MqModule,
    RetrievalModule,
    MongooseModule.forFeature([
      { name: DocumentContent.name, schema: DocumentContentSchema },
    ]),
  ],
  controllers: [DocumentController],
  providers: [
    DocumentService,
    FileParserService,
    MineruParserService,
    ImageParserService,
    DocumentClassificationService,
  ],
  exports: [DocumentService],
})
export class DocumentModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((_req: Request, res: Response, next: NextFunction) => {
        // Middleware runs before authentication guards, including for errors.
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        next();
      })
      .forRoutes({ path: 'documents/:id/png-original', method: RequestMethod.GET });
  }
}

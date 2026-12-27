import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { CodeModule } from '../code/code.module';
import {
  DocumentContent,
  DocumentContentSchema,
} from '../document/schemas/document-content.schema';
import { MemoryModule } from '../memory/memory.module';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { ConversationContextModule } from '../conversation-context/conversation-context.module';
import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { QaSourcesController } from './qa-sources.controller';
import { QaSourcesService } from './qa-sources.service';

@Module({
  imports: [
    RetrievalModule,
    MemoryModule,
    ConversationContextModule,
    CodeModule,
    MongooseModule.forFeature([
      { name: DocumentContent.name, schema: DocumentContentSchema },
    ]),
  ],
  controllers: [ChatController, QaSourcesController],
  providers: [ChatService, QaSourcesService],
  exports: [ChatService],
})
export class ChatModule {}

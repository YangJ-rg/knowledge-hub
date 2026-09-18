import { IsOptional, IsString, IsUUID } from 'class-validator';
import { AskDocumentDto } from '../../retrieval/dto/ask-document.dto';

export class ChatAskSseDto extends AskDocumentDto {
  @IsOptional()
  @IsString()
  sessionId?: string;

  /**
   * 刷新页面后恢复尚未完成的问答。传入该 ID 时复用已经持久化的用户问题，
   * 避免恢复请求再次插入一条重复的用户消息。
   */
  @IsOptional()
  @IsUUID()
  pendingQuestionId?: string;
}

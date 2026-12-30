import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Res,
  Optional,
} from '@nestjs/common';
import type { Response } from 'express';
import { DocumentAskService } from '../retrieval/document-ask.service';
import { presentAnswer } from '../retrieval/answer-presentation';
import { ChatService } from './chat.service';
import { ChatAskSseDto } from './dto/chat-ask-sse.dto';
import { CreateChatSessionDto } from './dto/create-chat-session.dto';
import { QueryChatSessionDto } from './dto/query-chat-session.dto';
import { QueryQaRecordDto } from './dto/query-qa-record.dto';
import { ReviewQaRecordDto } from './dto/review-qa-record.dto';
import { SubmitQaFeedbackDto } from './dto/submit-qa-feedback.dto';
import { RequirePermission } from '../common/security/auth.decorator';
import { RBAC_PERMISSIONS } from '../rbac/rbac.types';
import { CurrentUser } from '../common/security/current-user.decorator';
import type { AuthenticatedUser } from '../common/security/auth.types';
import {
  resolveRequestTeams,
  resolveRequestUserId,
} from '../common/security/request-user';
import { McpPendingCallService } from '../mcp/mcp-pending-call.service';

@Controller('chat')
export class ChatController {
  private readonly activeAskAbortControllers = new Map<
    string,
    AbortController
  >();

  constructor(
    private readonly chatService: ChatService,
    private readonly documentAskService: DocumentAskService,
    @Optional() private readonly mcpPendingCalls?: McpPendingCallService,
  ) {}

  @Get('sessions')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  listSessions(
    @Query() query: QueryChatSessionDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.listSessions({
      ...query,
      userId: resolveRequestUserId(user, query.userId, {
        required: Boolean(user),
      }),
    });
  }

  @Post('sessions')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  createSession(
    @Body() dto: CreateChatSessionDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.createSession({
      ...dto,
      userId: resolveRequestUserId(user, dto.userId, {
        required: Boolean(user),
      }),
    });
  }

  @Get('sessions/:id')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  async getSession(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const session = await this.chatService.getSession(
      id,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
    return { ...session, lastMessage: null };
  }

  @Get('sessions/:id/messages')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  listMessages(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
    @Query('limit') limit?: string,
    @Query('beforeSequence') before?: string,
  ) {
    const owner = resolveRequestUserId(user, undefined, {
      required: Boolean(user),
    });
    return this.chatService.listMessages(
      id,
      owner,
      limit,
      before,
      resolveRequestTeams(user),
    );
  }

  @Get('sessions/:id/turns/:questionId')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  turn(
    @Param('id') id: string,
    @Param('questionId') questionId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.turn(
      id,
      questionId,
      resolveRequestUserId(user, undefined, { required: true }),
      resolveRequestTeams(user),
    );
  }

  @Get('sessions/:id/short-term-memories')
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_READ)
  listShortTermMemories(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.listShortTermMemories(
      id,
      resolveRequestUserId(user, userId, { required: Boolean(user) }),
    );
  }

  @Delete('sessions/:id/short-term-memories')
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_DELETE)
  clearShortTermMemories(
    @Param('id') id: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.clearShortTermMemories(
      id,
      resolveRequestUserId(user, userId, { required: Boolean(user) }),
    );
  }

  @Delete('sessions/:id/short-term-memories/:key')
  @RequirePermission(RBAC_PERMISSIONS.MEMORY_DELETE)
  removeShortTermMemory(
    @Param('id') id: string,
    @Param('key') key: string,
    @Query('userId') userId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.removeShortTermMemory(
      id,
      key,
      resolveRequestUserId(user, userId, { required: Boolean(user) }),
    );
  }

  @Delete('sessions/:id')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  removeSession(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.removeSession(
      id,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
  }

  @Get('qa-records')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  listQaRecords(
    @Query() query: QueryQaRecordDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.listQaRecords(
      {
        ...query,
        userId: resolveRequestUserId(user, query.userId, {
          required: Boolean(user),
        }),
      },
      resolveRequestTeams(user),
    );
  }

  @Post('qa-records/:id/feedback')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  submitFeedback(
    @Param('id') id: string,
    @Body() dto: SubmitQaFeedbackDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.submitQaFeedback(
      id,
      dto,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
  }

  @Get('qa-records/:id/code-evidence')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_READ)
  listCodeEvidence(
    @Param('id') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.listCodeEvidence(
      id,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
      resolveRequestTeams(user),
    );
  }

  @Patch('qa-records/:id/review')
  @RequirePermission(RBAC_PERMISSIONS.EVALUATION_REVIEW)
  reviewQaRecord(
    @Param('id') id: string,
    @Body() dto: ReviewQaRecordDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.chatService.reviewQaRecord(
      id,
      dto,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
  }

  @Get('ask/sse')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  async askSse(
    @Query() dto: ChatAskSseDto,
    @Res() response: Response,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    dto.userId = resolveRequestUserId(user, dto.userId, {
      required: Boolean(user),
    });
    dto.teamIds = resolveRequestTeams(user);
    dto.role = undefined;
    // 浏览器点击“停止”会中断 SSE 连接；把断开事件传给问答链，
    // 让正在进行的模型调用也能收到 abort，而不是只停止前端显示。
    const abortController = new AbortController();
    response.once('close', () => abortController.abort());
    const session = await this.chatService.ensureSession({
      sessionId: dto.sessionId,
      title: dto.query,
      userId: dto.userId,
    });
    if (abortController.signal.aborted) {
      response.end();
      return;
    }
    // 先持久化用户问题，再开始耗时的检索/生成。这样即使浏览器刷新导致
    // SSE 中断，重新打开会话时也能根据 pendingQuestionId 自动恢复本轮问答。
    const pendingQuestion = dto.pendingQuestionId
      ? await this.chatService.getPendingQuestion(
          session.id,
          dto.pendingQuestionId,
          dto.userId,
        )
      : {
          ...(await this.chatService.persistPendingQuestion({
            sessionId: session.id,
            question: dto.query,
            knowledgeScope: dto.knowledgeScope,
          })),
          question: dto.query,
          knowledgeScope: dto.knowledgeScope,
        };
    const askKey = this.askKey(session.id, pendingQuestion.messageId);
    this.activeAskAbortControllers.set(askKey, abortController);
    response.once('close', () => {
      abortController.abort();
      this.activeAskAbortControllers.delete(askKey);
    });
    if (abortController.signal.aborted) {
      this.activeAskAbortControllers.delete(askKey);
      await this.chatService.cancelPendingQuestion(
        session.id,
        pendingQuestion.messageId,
        dto.userId,
      );
      response.end();
      return;
    }

    // 以数据库中的待处理问题为准，避免客户端刷新期间的临时状态被篡改。
    if (dto.pendingQuestionId) {
      dto.query = pendingQuestion.question;
      if (
        !dto.knowledgeScope &&
        (pendingQuestion.knowledgeScope === 'knowledge' ||
          pendingQuestion.knowledgeScope === 'code' ||
          pendingQuestion.knowledgeScope === 'auto')
      ) {
        dto.knowledgeScope = pendingQuestion.knowledgeScope;
      }
    }

    return this.documentAskService.pipeAskUiMessageStream(dto, response, {
      sessionId: session.id,
      pendingQuestionId: pendingQuestion.messageId,
      abortSignal: abortController.signal,
      onMcpInputRequired: async (request) => {
        if (!this.mcpPendingCalls || !dto.userId) {
          throw new Error('MCP 补参服务未加载');
        }
        return this.mcpPendingCalls.create({
          sessionId: session.id,
          sourceMessageId: pendingQuestion.messageId,
          userId: dto.userId,
          ...request,
        });
      },
      onFinish: (askResponse, lifecycle) =>
        this.chatService.persistAskResult({
          sessionId: session.id,
          question: dto.query,
          response: askResponse,
          pendingQuestionId: pendingQuestion.messageId,
          pendingTurnId: pendingQuestion.turnId,
          onContextCompressionStatus: lifecycle.onContextCompressionStatus,
        }),
    });
  }

  @Post('sessions/:sessionId/pending-questions/:messageId/cancel')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  async cancelPendingQuestion(
    @Param('sessionId') sessionId: string,
    @Param('messageId') messageId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    this.activeAskAbortControllers
      .get(this.askKey(sessionId, messageId))
      ?.abort();
    return this.chatService.cancelPendingQuestion(
      sessionId,
      messageId,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
  }

  @Post('sessions/:sessionId/active-asks/cancel')
  @RequirePermission(RBAC_PERMISSIONS.CHAT_WRITE)
  async cancelActiveAsks(
    @Param('sessionId') sessionId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const prefix = `${sessionId}:`;
    for (const [key, controller] of this.activeAskAbortControllers) {
      if (!key.startsWith(prefix)) continue;
      controller.abort();
      this.activeAskAbortControllers.delete(key);
    }
    return this.chatService.cancelActivePendingQuestions(
      sessionId,
      resolveRequestUserId(user, undefined, { required: Boolean(user) }),
    );
  }

  @Get('mcp-input-requests')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_USE)
  listMcpInputRequests(
    @Query('sessionId') sessionId: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    return this.mcpPendingCalls?.list(String(user?.id ?? ''), sessionId) ?? [];
  }

  @Post('mcp-input-requests/:requestId/confirm')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_USE)
  async confirmMcpInput(
    @Param('requestId') id: string,
    @Body() body: { arguments?: Record<string, unknown> },
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    await this.documentAskService.assertMultiIntentResumeAccess(
      id,
      String(user?.id ?? ''),
    );
    const result = await this.mcpPendingCalls?.confirm(
      id,
      String(user?.id ?? ''),
      body.arguments ?? {},
    );
    if (result?.status === 'completed') {
      const resumed = await this.documentAskService.resumeMultiIntent(
        id,
        String(user?.id ?? ''),
        {
          text:
            typeof result.result === 'string'
              ? result.result
              : JSON.stringify(result.result),
          valid: result.outputAccepted !== false,
        },
      );
      if (resumed?.sessionId) {
        if (result.app) resumed.response.apps = [result.app];
        const qaRecordId = await this.chatService.persistIntentContinuation(
          resumed.sessionId,
          String(user?.id ?? ''),
          resumed.response,
        );
        return {
          ...result,
          answer: resumed.response.answer,
          intentResponse: presentAnswer({
            ...resumed.response,
            observability: { ...resumed.response.observability, qaRecordId },
          }),
        };
      }
    }
    if (result?.answer && result.sessionId) {
      await this.chatService.ensureMcpContinuation({
        sessionId: result.sessionId,
        userId: String(user?.id ?? ''),
        requestId: id,
        answer: result.answer,
        app: result.app,
      });
    }
    return result;
  }

  @Post('mcp-input-requests/:requestId/cancel')
  @RequirePermission(RBAC_PERMISSIONS.MCP_SERVICE_USE)
  async cancelMcpInput(
    @Param('requestId') id: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const userId = String(user?.id ?? '');
    const result = await this.mcpPendingCalls?.cancel(id, userId);
    if (result?.status === 'cancelled') {
      const resumed = await this.documentAskService.resumeMultiIntent(
        id,
        userId,
        { text: '用户已取消工具调用。', valid: false },
      );
      if (resumed?.sessionId) {
        const qaRecordId = await this.chatService.persistIntentContinuation(
          resumed.sessionId,
          userId,
          resumed.response,
        );
        return {
          ...result,
          answer: resumed.response.answer,
          intentResponse: presentAnswer({
            ...resumed.response,
            observability: { ...resumed.response.observability, qaRecordId },
          }),
        };
      }
    }
    return result;
  }

  private askKey(sessionId: string, messageId: string) {
    return `${sessionId}:${messageId}`;
  }
}

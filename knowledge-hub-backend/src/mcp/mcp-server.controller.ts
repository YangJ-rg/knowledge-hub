import {
  All,
  Controller,
  HttpException,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/security/auth.decorator';
import { ConfigService } from '@nestjs/config';
import { MCP_CONFIG_NAMESPACE, type McpConfig } from '../config/mcp.config';
import { McpServerService } from './mcp-server.service';

@Controller()
export class McpServerController {
  private readonly config: McpConfig;

  constructor(
    config: ConfigService,
    private readonly server: McpServerService,
  ) {
    const value = config.get<McpConfig>(MCP_CONFIG_NAMESPACE);
    if (!value) throw new Error('MCP 配置未加载');
    this.config = value;
  }

  @Public()
  @All('mcp')
  async handle(@Req() request: Request, @Res() response: Response) {
    if (!this.config.enabled || !this.config.serverEnabled) {
      response.status(404).json({ message: 'MCP Server 未启用' });
      return;
    }
    if (this.config.serverApiKey) {
      const apiKey = request.header('x-api-key');
      const bearer = request
        .header('authorization')
        ?.replace(/^Bearer\s+/i, '');
      if (
        apiKey !== this.config.serverApiKey &&
        bearer !== this.config.serverApiKey &&
        !bearer
      ) {
        throw new UnauthorizedException('MCP API Key 无效');
      }
    }
    try {
      await this.server.handle(request, response, request.body, this.config);
    } catch (error) {
      if (!response.headersSent) {
        const status = error instanceof HttpException ? error.getStatus() : 400;
        response.status(status).json({
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
}

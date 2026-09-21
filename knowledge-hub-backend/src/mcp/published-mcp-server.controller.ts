import { All, Controller, HttpException, Param, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/security/auth.decorator';
import { PublishedMcpServerService } from './published-mcp-server.service';

@Controller('mcp/apps')
export class PublishedMcpServerController {
  constructor(private readonly server: PublishedMcpServerService) {}
  @Public() @All(':slug')
  async handle(@Param('slug') slug: string, @Req() request: Request, @Res() response: Response) {
    try { await this.server.handle(slug, request, response, request.body); }
    catch (error) { if (!response.headersSent) response.status(error instanceof HttpException ? error.getStatus() : 400).json({ message: error instanceof Error ? error.message : String(error) }); }
  }
}

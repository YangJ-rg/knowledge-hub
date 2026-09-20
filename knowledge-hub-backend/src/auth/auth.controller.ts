import {
  Body,
  Controller,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/security/auth.decorator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

@Public()
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  async register(@Body() input: RegisterDto) {
    return this.publicSession(await this.authService.register(input));
  }

  @Post('login')
  async login(
    @Body() input: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.authService.login(input);
    this.setRefreshCookie(
      request,
      response,
      result.refreshToken,
      result.remember,
    );
    return this.publicSession(result);
  }

  @Post('refresh')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const token = this.readCookie(request, 'kh_refresh_token');
    if (!token) throw new UnauthorizedException('没有可恢复的登录会话');
    const result = await this.authService.refresh(token);
    this.setRefreshCookie(
      request,
      response,
      result.refreshToken,
      result.remember,
    );
    return this.publicSession(result);
  }

  @Post('logout')
  logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    response.clearCookie('kh_refresh_token', this.cookieOptions(request));
    return { loggedOut: true };
  }

  private publicSession(result: Awaited<ReturnType<AuthService['login']>>) {
    const { refreshToken: _refreshToken, ...session } = result;
    return session;
  }

  private setRefreshCookie(
    request: Request,
    response: Response,
    token: string,
    remember: boolean,
  ) {
    response.cookie('kh_refresh_token', token, {
      ...this.cookieOptions(request),
      ...(remember ? { maxAge: 30 * 24 * 60 * 60 * 1000 } : {}),
    });
  }

  private cookieOptions(request: Request) {
    const forwardedProtocol = String(request.header('x-forwarded-proto') ?? '')
      .split(',')[0]
      .trim();
    return {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: request.secure || forwardedProtocol === 'https',
      // 浏览器访问路径带 /api 前缀；Vite/Nginx 仅在代理到后端时移除它。
      path: '/api/auth',
    };
  }

  private readCookie(request: Request, name: string) {
    const prefix = `${name}=`;
    for (const part of String(request.headers.cookie ?? '').split(';')) {
      const value = part.trim();
      if (value.startsWith(prefix)) {
        try {
          return decodeURIComponent(value.slice(prefix.length));
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }
}

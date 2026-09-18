import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import type { AuthenticatedUser } from './auth.types';

/** 统一从认证上下文取用户 ID；请求参数中的 userId 只允许与认证身份一致。 */
export function resolveRequestUserId(
  user: AuthenticatedUser | undefined,
  claimedUserId?: string | null,
  options: { required?: boolean } = {},
) {
  const claimed = claimedUserId?.trim();
  if (user?.id) {
    if (claimed && claimed !== user.id) {
      throw new BadRequestException('请求用户与登录身份不一致');
    }
    return user.id;
  }
  if (options.required) throw new UnauthorizedException('请先登录');
  return undefined;
}

export function resolveRequestTeams(user: AuthenticatedUser | undefined) {
  return [
    ...new Set(
      (user?.teamIds ?? []).map((id) => String(id).trim()).filter(Boolean),
    ),
  ];
}

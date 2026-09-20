import type { Request } from 'express';

export interface AuthenticatedUser {
  id: string;
  name?: string;
  username?: string;
  roleCodes: string[];
  teamIds: string[];
  tokenVersion?: number;
  tokenId?: string;
  claims?: Record<string, unknown>;
  isSystemAdmin?: boolean;
}

export type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

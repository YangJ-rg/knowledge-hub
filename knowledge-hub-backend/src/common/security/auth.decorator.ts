import { SetMetadata } from '@nestjs/common';

export const PUBLIC_ROUTE_KEY = 'security:public';
export const REQUIRED_PERMISSION_KEY = 'security:permission';

export const Public = () => SetMetadata(PUBLIC_ROUTE_KEY, true);
export const RequirePermission = (...permissions: string[]) =>
  SetMetadata(REQUIRED_PERMISSION_KEY, permissions);

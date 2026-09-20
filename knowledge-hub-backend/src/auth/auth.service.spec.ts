import { ConfigService } from '@nestjs/config';
import { UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import type { AuthUserEntity } from './entities/auth-user.entity';

describe('AuthService persistent sessions', () => {
  const user = {
    id: 'user-1',
    username: 'tester',
    displayName: 'Tester',
    passwordHash: 'unused',
    status: 'active',
    tokenVersion: 3,
  } as AuthUserEntity;

  function createService() {
    const users = {
      findOne: jest.fn().mockResolvedValue(user),
    };
    const entityManager = { query: jest.fn() };
    const config = {
      get: jest.fn().mockReturnValue({
        security: { jwtSecret: 'test-secret-with-at-least-32-characters' },
      }),
    } as unknown as ConfigService;
    const service = new AuthService(
      users as never,
      entityManager as never,
      config,
    );
    jest
      .spyOn(
        service as unknown as { verifyPassword: () => Promise<boolean> },
        'verifyPassword',
      )
      .mockResolvedValue(true);
    jest
      .spyOn(
        service as unknown as { ensureDefaultUserRole: () => Promise<void> },
        'ensureDefaultUserRole',
      )
      .mockResolvedValue();
    return { service, users };
  }

  it('issues and rotates a 30-day refresh token for remembered logins', async () => {
    const { service } = createService();
    const login = await service.login({
      username: 'tester',
      password: 'password1',
      remember: true,
    });

    expect(login.remember).toBe(true);
    expect(login.refreshExpiresIn).toBe(30 * 24 * 60 * 60);

    const refreshed = await service.refresh(login.refreshToken);
    expect(refreshed.accessToken).toBeTruthy();
    expect(refreshed.refreshToken).toBeTruthy();
    expect(refreshed.refreshToken).not.toBe(login.refreshToken);
    expect(refreshed.user.id).toBe(user.id);
  });

  it('rejects refresh when the account token version changed', async () => {
    const { service, users } = createService();
    const login = await service.login({
      username: 'tester',
      password: 'password1',
      remember: true,
    });
    users.findOne.mockResolvedValue({ ...user, tokenVersion: 4 });

    await expect(service.refresh(login.refreshToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });
});

import { BadRequestException } from '@nestjs/common';
import { CodeRepositoryService } from './code-repository.service';

describe('CodeRepositoryService Git 地址校验', () => {
  const service = new CodeRepositoryService({} as never, {} as never);
  const validate = (url: string) =>
    (
      service as unknown as {
        validateGitUrl: (value: string) => {
          host: string;
          normalizedUrl: string;
          repositoryName: string;
        };
      }
    ).validateGitUrl(url);

  it('接受默认允许列表中的 HTTPS 和 SSH 地址', () => {
    expect(validate('https://github.com/example/order-service.git')).toEqual(
      expect.objectContaining({
        host: 'github.com',
        repositoryName: 'order-service',
      }),
    );
    expect(validate('git@gitlab.com:example/order-service.git')).toEqual(
      expect.objectContaining({ host: 'gitlab.com' }),
    );
    expect(
      validate('https://igit.58corp.com/example/order-service.git'),
    ).toEqual(expect.objectContaining({ host: 'igit.58corp.com' }));
  });

  it('拒绝 Token、文件协议和非允许主机', () => {
    expect(() =>
      validate('https://token@github.com/example/private.git'),
    ).toThrow(BadRequestException);
    expect(() => validate('file:///tmp/private-repository')).toThrow(
      BadRequestException,
    );
    expect(() => validate('https://internal.example.com/project.git')).toThrow(
      BadRequestException,
    );
  });
});

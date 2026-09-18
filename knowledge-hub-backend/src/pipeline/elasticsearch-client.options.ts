import type { ClientOptions } from '@elastic/elasticsearch';

interface ElasticsearchConnectionConfig {
  node: string;
  username: string;
  password: string;
}

/**
 * 统一生成 Elasticsearch 客户端参数。
 *
 * 即使调用方绕过 Nest 的环境变量校验，这里仍会拒绝创建匿名客户端，避免
 * 配置回退为无认证访问。错误信息不会包含实际凭据。
 */
export function elasticsearchClientOptions(
  config: ElasticsearchConnectionConfig,
): ClientOptions {
  const username = config.username?.trim();
  const password = config.password;
  if (!username || !password) {
    throw new Error('Elasticsearch authentication credentials are required');
  }
  return {
    node: config.node,
    auth: { username, password },
  };
}

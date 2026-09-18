import { registerAs } from '@nestjs/config';

export interface RustfsConfig {
  enabled: boolean;
  endpoint: string;
  accessKey: string;
  secretKey: string;
  region: string;
  bucket: string;
  publicUrl: string;
}

export const RUSTFS_CONFIG_NAMESPACE = 'rustfs';

/**
 * 统一注册 RustFS 配置命名空间。
 *
 * 触发时机：
 * - 应用启动时，`ConfigModule.forRoot({ load: [...] })` 会执行这里的工厂函数；
 * - 执行结果会以 `rustfs` 为 key 缓存在 Nest 配置容器里，后续由 `ConfigService` 统一读取。
 *
 * 这样做的目的，是把 RustFS 相关环境变量的“变量名、默认值、兜底规则”集中到一个地方，
 * 避免这些细节散落在业务服务里，后续新增对象存储消费者时也能直接复用同一份配置。
 */
const rustfsConfig = registerAs(RUSTFS_CONFIG_NAMESPACE, (): RustfsConfig => {
  // endpoint 是后续多个字段的基础输入：
  // - `endpoint` 本身用于 S3 SDK 连接对象存储；
  // - `publicUrl` 未单独配置时，也会回退到这个地址作为对外访问前缀。
  // 因此先单独取出，避免后面重复写同样的环境变量回退逻辑。
  const endpoint = process.env.RUSTFS_ENDPOINT ?? 'http://localhost:9000';

  return {
    // 约定只有显式写成字符串 "false" 才关闭上传能力，
    // 这样本地开发时即使没有配置 `.env`，也能默认连到本地 RustFS/MinIO。
    enabled: process.env.RUSTFS_ENABLED?.toLowerCase() !== 'false',
    endpoint,
    accessKey: process.env.RUSTFS_ACCESS_KEY ?? 'rustfsadmin',
    secretKey: process.env.RUSTFS_SECRET_KEY ?? 'rustfsadmin',
    region: process.env.RUSTFS_REGION ?? 'us-east-1',
    bucket: process.env.RUSTFS_BUCKET ?? 'knowledge-hub',
    // `publicUrl` 允许与 SDK 连接地址分离：
    // - 未配置时，默认复用 `endpoint`，本地可以直接访问；
    // - 配置 CDN / 网关 / 反向代理时，业务返回给前端的 URL 可以单独切到外网域名。
    // 同时去掉末尾斜杠，避免后续拼接 `/{bucket}/{key}` 时产生双斜杠。
    publicUrl: (process.env.RUSTFS_PUBLIC_URL ?? endpoint).replace(/\/$/, ''),
  };
});

export default rustfsConfig;

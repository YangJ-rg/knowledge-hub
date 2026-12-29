import {
  CreateBucketCommand,
  HeadBucketCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { extname } from 'path';
import { Readable } from 'node:stream';
import {
  RUSTFS_CONFIG_NAMESPACE,
  type RustfsConfig,
} from '../config/rustfs.config';

export interface UploadBytesOptions {
  /** 原始文件名。用于推导扩展名，并参与生成最终对象 key。 */
  fileName: string;
  /** 上传给对象存储时写入的 MIME 类型。 */
  contentType: string;
  /** 对象 key 前缀，默认 documents。不同业务可借此前缀把文件分目录存放。 */
  prefix?: string;
  /** 服务端生成的同一文件写入标识，用于断点接管。 */
  stableObjectId?: string;
}

/**
 * RustFS 文件存储服务（S3 兼容）。
 *
 * 这个服务负责两件事：
 * 1. 在模块启动时，按环境变量初始化一个 S3 兼容客户端；
 * 2. 在业务侧需要上传原文件 / 解析产物时，统一完成 bucket 检查、对象上传、URL 拼接。
 *
 * 之所以封装成单独服务，而不是把 S3 SDK 直接散落在业务代码里，
 * 是为了让 DocumentService / 解析器层只关心“上传一个字节流并拿回访问地址”，
 * 不需要了解 endpoint、bucket、重试与路径命名这些底层细节。
 */
@Injectable()
export class RustfsService implements OnModuleInit {
  private readonly logger = new Logger(RustfsService.name);
  /** S3 兼容客户端。未初始化成功前保持 null，调用方可通过 isEnabled() 判断。 */
  private client: S3Client | null = null;
  /** 运行期开关：由 RUSTFS_ENABLED 控制，显式设为 false 时整条上传链路跳过。 */
  private enabled = false;
  /** 目标 bucket 名称，初始化时从配置读取。 */
  private bucket = '';
  /** 生成对外访问 URL 时使用的基础地址，默认与 endpoint 一致。 */
  private publicBaseUrl = '';

  constructor(private readonly config: ConfigService) {}

  /**
   * Nest 模块初始化钩子。
   *
   * 触发时机：
   * - 应用启动、依赖注入完成后自动调用；
   * - 只会在服务初始化阶段执行一次。
   *
   * 这里不做真正的上传，只做“是否启用 + 基础配置 + 客户端构建”。
   * bucket 校验/创建会先尝试一次，但即使失败也不会阻断服务启动，
   * 因为本地开发时对象存储可能晚于 Nest 服务启动；真正上传时还会再兜底重试。
   */
  onModuleInit() {
    const config = this.config.get<RustfsConfig>(RUSTFS_CONFIG_NAMESPACE);

    if (!config) {
      this.logger.error('RustFS 配置未加载，文件上传将跳过');

      return;
    }

    this.enabled = config.enabled;

    if (!this.enabled) {
      this.logger.warn('RustFS 已禁用（RUSTFS_ENABLED=false），文件上传将跳过');

      return;
    }

    const { endpoint, accessKey, secretKey, region, bucket, publicUrl } =
      config;

    this.bucket = bucket;
    this.publicBaseUrl = publicUrl;

    // RustFS / MinIO 这类 S3 兼容服务通常需要 path-style URL，
    // 例如 http://host:9000/bucket/key，而不是 bucket.host:9000/key。
    this.client = new S3Client({
      endpoint,
      region,
      credentials: {
        accessKeyId: accessKey,
        secretAccessKey: secretKey,
      },
      forcePathStyle: true,
    });

    this.logger.log(
      `RustFS 已配置: endpoint=${endpoint}, bucket=${this.bucket}, public=${this.publicBaseUrl}`,
    );

    // 启动阶段先“预热”一次 bucket：
    // - 成功：后续首个上传请求会更快；
    // - 失败：只记录日志，不影响主服务启动。
    void this.ensureBucket().catch((err) => {
      this.logger.warn(
        `RustFS 初始化 bucket 失败（首次上传时会重试）: ${err instanceof Error ? err.message : err}`,
      );
    });
  }

  /** 供业务层判断当前是否真的可以走对象存储上传。 */
  isEnabled(): boolean {
    return this.enabled && this.client != null;
  }

  /**
   * 上传字节流并返回可访问 URL：`{publicBase}/{bucket}/{key}`。
   *
   * 参数语义：
   * - `bytes`：原始二进制内容，可以是 Buffer，也可以是 Uint8Array；
   * - `options.fileName`：用于推导扩展名，并参与生成更可读的对象 key；
   * - `options.contentType`：写入对象元数据，方便浏览器或下游服务识别文件类型；
   * - `options.prefix`：可选业务目录前缀，例如 `documents`、`pdf-images`。
   *
   * 上传前会再次确保 bucket 存在，这是为了兜住“服务启动时对象存储尚未就绪”的场景。
   */
  async uploadBytes(
    bytes: Buffer | Uint8Array,
    options: UploadBytesOptions,
  ): Promise<string> {
    return (await this.uploadObject(bytes, options)).url;
  }

  async uploadObject(bytes: Buffer | Uint8Array, options: UploadBytesOptions) {
    if (!this.isEnabled() || !this.client) {
      throw new ServiceUnavailableException(
        'RustFS 未启用或未配置，无法上传文件',
      );
    }

    // 即使 onModuleInit 已经做过一次 bucket 检查，这里仍要再做一次：
    // 上传接口是真正的业务入口，必须保证在对象存储晚启动时也能自恢复。
    await this.ensureBucket();

    // prefix 去掉首尾斜杠，避免调用方传入 "/documents/" 这类值时拼出脏路径。
    const prefix = (options.prefix ?? 'documents').replace(/^\/+|\/+$/g, '');
    // 优先保留原文件名里的扩展名；若文件名缺少扩展名，再根据 MIME 猜一个兜底扩展。
    const ext = extname(options.fileName) || guessExt(options.contentType);
    // key 中保留一段“可读文件名”，便于排查；同时清洗特殊字符，避免对象 key 过脏。
    const safeBase = sanitizeBaseName(options.fileName);
    // 统一采用“业务前缀 / 日期目录 / 文件名-UUID.扩展名”结构：
    // - 日期目录便于按天管理；
    // - UUID 解决重名覆盖问题；
    // - 保留原文件名有利于日志排查。
    const stableObjectId = options.stableObjectId;
    if (stableObjectId && !/^[a-f0-9]{64}$/.test(stableObjectId)) {
      throw new Error('Invalid stable object ID');
    }
    const key = stableObjectId
      ? `${prefix}/uploads/${stableObjectId}${extname(options.fileName)}`
      : `${prefix}/${formatDatePath()}/${safeBase}-${randomUUID()}${ext}`;
    // AWS SDK 最终需要 Buffer/Uint8Array；这里统一转成 Buffer，便于拿到准确长度。
    const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: options.contentType,
        ContentLength: body.length,
      }),
    );

    // 对外返回的是“可直接访问”的 URL，而不是 SDK 内部使用的 endpoint。
    // 这样在接入 CDN / 反向代理后，业务侧无需感知底层地址变化。
    const url = `${this.publicBaseUrl}/${this.bucket}/${key}`;
    this.logger.log(
      `RustFS 上传成功: key=${key}, size=${body.length}, url=${url}`,
    );

    return { key, url };
  }

  async readOriginalObject(key: string): Promise<Readable> {
    if (!this.client || !this.isEnabled()) {
      throw new ServiceUnavailableException('原文件存储暂不可用');
    }
    try {
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!(result.Body instanceof Readable)) {
        throw new ServiceUnavailableException('原文件存储暂不可用');
      }
      return result.Body;
    } catch (error) {
      if (this.isNotFoundError(error)) throw new NotFoundException('原文件不可下载');
      throw new ServiceUnavailableException('原文件存储暂不可用');
    }
  }

  private isNotFoundError(error: unknown) {
    return error instanceof Error && ['NoSuchKey', 'NotFound'].includes(error.name);
  }

  /**
   * 确保目标 bucket 存在。
   *
   * 逻辑分两步：
   * 1. 先 HeadBucket 探测 bucket 是否已存在；
   * 2. 若不存在，再尝试创建。
   *
   * 这里对“并发创建导致已存在”的错误做了吞掉处理，
   * 因为多实例同时启动或多请求同时首传时，这属于预期竞争，不应让业务失败。
   */
  private async ensureBucket(): Promise<void> {
    if (!this.client) return;

    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));

      return;
    } catch {
      // HeadBucket 失败时，不急着区分具体错误码，统一走创建逻辑兜底。
    }

    try {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));

      this.logger.log(`RustFS bucket 已创建: ${this.bucket}`);
    } catch (err) {
      // 并发创建时，另一个实例可能已经先创建成功了。
      // 这类“已存在”错误应视为成功，其余错误才继续向上抛。
      const message = err instanceof Error ? err.message : String(err);

      if (
        !/BucketAlreadyOwnedByYou|BucketAlreadyExists|already exists/i.test(
          message,
        )
      ) {
        throw err;
      }
    }
  }
}

/** 生成按天分目录的路径，格式如 `2026/07/20`。 */
function formatDatePath(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');

  return `${y}/${m}/${day}`;
}

/**
 * 清洗文件基础名，避免对象 key 中出现过多特殊字符。
 *
 * 处理规则：
 * - 去掉最后一个扩展名；
 * - 仅保留字母、数字、下划线、中文、点、短横线；
 * - 其他字符统一替换为 `_`；
 * - 最长截断到 64 个字符，避免 key 过长难以排查。
 */
function sanitizeBaseName(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '') || 'file';
  return base.replace(/[^\w\u4e00-\u9fff.-]+/g, '_').slice(0, 64);
}

/**
 * 当文件名本身没有扩展名时，根据 MIME 类型猜一个兜底扩展名。
 *
 * 这里只覆盖当前项目常见上传类型；
 * 未命中时返回空串，允许对象 key 不带扩展名继续上传。
 */
function guessExt(contentType: string): string {
  switch (contentType) {
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'application/pdf':
      return '.pdf';
    default:
      return '';
  }
}

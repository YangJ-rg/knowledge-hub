# 独立部署包第三方说明

本包包含 Knowledge Hub 自有部署工具、Compose 声明、初始化脚本、说明文档与校验元数据。参见 LICENSE（Apache-2.0）和 NOTICE。Python 工具仅使用主机标准库。包内不包含应用镜像、第三方镜像或软件包、模型、IK 压缩包、MinerU、Mem0 或样本库。

下列项目由运行者在部署时另行取得。请在使用、托管或再分发前审阅对应版本的官方条款及依赖声明。以下链接用于定位上游，实际镜像以 compose.yaml 的摘要为准。

| 依赖 | 用途 | 上游 |
| --- | --- | --- |
| pgvector/pgvector pg16 | PostgreSQL 元数据和权限 | https://github.com/pgvector/pgvector |
| mongo 7-jammy | MongoDB 正文 | https://www.mongodb.com/legal/licensing/server-side-public-license |
| rabbitmq 3.13-management | 异步任务 | https://www.rabbitmq.com/ |
| redis 7-alpine | 会话记忆 | https://redis.io/legal/licenses/ |
| elasticsearch 8.17.0 | 搜索与向量索引 | https://www.elastic.co/licensing/elastic-license |
| analysis-ik 8.17.0 | 中文分词 | https://github.com/infinilabs/analysis-ik |
| rustfs/rustfs | 对象存储 | https://github.com/rustfs/rustfs |
| 可选的外部 MinerU | 文档解析增强 | https://github.com/opendatalab/MinerU |

本包不授予这些依赖的额外许可，尤其未确认 Elasticsearch 与 IK 的组合再分发、MinerU 或模型权重的再分发权。使用者须自行确认适用场景、插件权限、服务条款和数据合规。请分别保留应用镜像随附的许可证、通知和对应版本的 SBOM。正式上线前另行审核已知漏洞、上游支持周期及升级计划。

# Knowledge Hub 1.0.0-rc.1 本地镜像安装指南

本指南仅适用于单独交付的本地候选归档。已公开的同名镜像有独立摘要及安装入口，请勿与本地候选包混用。无需源码、Node、pnpm、本地构建或 Docker Hub 登录。请从可信渠道取得本地交付目录和独立校验值。应用镜像与部署工具分包。**需要联网获取未缓存的基础设施镜像和 IK 插件，问答还需自行配置模型。**

## 安装条件

- Linux 或 macOS 的本机 Docker Linux 容器引擎，当前默认上下文使用本地 Unix socket，Docker Compose ≥ 2.24，Python ≥ 3.9，建议 Docker 可用内存至少 8 GB、磁盘留出 20 GB。应用仅提供 linux/amd64，ARM 主机须先启用兼容仿真。使用与制品生成端兼容的 Docker 镜像存储格式，建议 Docker 29 containerd 镜像存储。
- 新建独立且仅自己可写的安装目录，勿在源码目录部署。默认仅占用 127.0.0.1:39830，不暴露数据库、后端和对象存储端口。多实例应隔离浏览器 Cookie（端口之间可共享 Cookie）。不要将候选版直接暴露到公网。
- 使用前审阅 LICENSE、NOTICE、THIRD_PARTY_NOTICES.md、镜像许可和 SBOM。默认会按 compose.yaml 中的固定摘要获取 pgvector/pgvector、MongoDB、RabbitMQ、Redis、RustFS 和官方 Elasticsearch 8.17.0，须允许匿名访问对应上游。受限网络或匿名限流时可提前另行合法取得相同摘要的依赖。双应用归档只含应用及其运行层，不含独立基础设施镜像。
- IK 由安装器从 https://release.infinilabs.com/analysis-ik/stable/elasticsearch-analysis-ik-8.17.0.zip 取得，或用 `--ik /path/to/ik.zip` 提供同一文件。固定 SHA-256 为 `8426e752b16efacc13a7098ca84b08a61a163d1778570697636f45efeffe4c1a`，来自本次上游 HTTPS 下载并核对描述符的文件，未获得上游独立签名。ES 在创建容器后从只读挂载校验并批量安装该插件。请先核实插件权限与许可，无法接受时请勿启动。

## 校验、解包、导入和启动

在交付目录执行。建议额外用 `(cd audit && shasum -a 256 -c SHA256SUMS)` 核验随附清单。Linux 缺少 shasum 时可使用 `sha256sum -c`。校验失败或解包目标已存在时停止，避免覆盖已有文件。

```sh
set -e
shasum -a 256 -c knowledge-hub-1.0.0-rc.1-local.tar.gz.sha256
shasum -a 256 -c knowledge-hub-apps-1.0.0-rc.1.tar.sha256
test ! -e knowledge-hub-1.0.0-rc.1-local
(umask 022 && tar -xzf knowledge-hub-1.0.0-rc.1-local.tar.gz)
cd knowledge-hub-1.0.0-rc.1-local
python3 install.py --archive ../knowledge-hub-apps-1.0.0-rc.1.tar
```

最后一行一次完成导入和启动。若希望分开执行，先运行 `python3 images.py load ../knowledge-hub-apps-1.0.0-rc.1.tar`，再运行 `python3 install.py`。镜像工具按部署包内的归档摘要、双标签、平台和候选清单核对。逐张核对本机 ID 或经典存储引擎的配置摘要，匹配则跳过，冲突时停止。只加载缺失的标签，再次核对 ID 与平台。不同引擎间的导入兼容性尚未实测。请勿同时执行其他导入、重打标签或部署。若已由可信渠道预载两张匹配镜像，校验并解包部署文件后，直接运行 `python3 install.py`。

应用标签为 `docker.io/yangjia8620/knowledge-hub:backend-1.0.0-rc.1` 与 `docker.io/yangjia8620/knowledge-hub:frontend-1.0.0-rc.1`，本地 ID 和配置摘要仅用于本次制品校验，不能用作已公开镜像的远端摘要。镜像许可证仍有 NOASSERTION 记录（后端 36、前端 1），此次本地交付不代表已取得公开再分发授权。安装器不拉取这两个标签，启动参数为 `docker compose up -d --pull never --no-build --wait`。请勿手动使用裸 Compose 命令，安装器会指定项目、文件和独立配置。

首次可在启动命令末尾添加 `--port 39832 --project khdemo01 --timeout 600` 指定未占用的端口、项目及健康等待秒数。项目名以 kh 开始，5–30 位小写字母或数字，默认随机。可加 `--mineru https://mineru.example.org` 指向已获授权且后端可达的独立服务，勿携带凭据。默认关闭 MinerU、图谱、外部 OCR、Mem0、Langfuse、重排和 Codex 工作进程。RustFS 用于内部保存原件和图片，未开放外部对象下载域名。正文存 MongoDB，元数据和权限存 PostgreSQL，搜索和向量索引存 ES。

## 第一次使用

1. 在浏览器打开 http://127.0.0.1:39830/ （自定义端口请替换）。注册并登录，确认账号已激活。新用户仅具普通用户权限，没有预置管理员。
2. 在安装目录执行 `python3 install.py --admin 已注册用户名`，请用实际用户名替换占位文字。底层通过 `docker compose exec -T backend node dist/scripts/grant-platform-admin.js 已注册用户名` 指定一个全局管理员。授权可重复，其他账号不变。缓存最长 60 秒，必要时等待后重新登录。
3. 管理员进入「AI智能问答 → 模型配置」，分别设置并启用向量和回答模型。填写可信 OpenAI 兼容 Base URL（含服务所需的 /v1）、模型名和各自密钥。容器内 localhost 指向容器本身。向量服务需支持 1024 维 embeddings，回答服务需支持 chat/completions 流式响应。确认模型可达、数据授权和费用后再处理文档。模型、模型服务或权重均未打包。未配置时可能无法建向量索引或仅返回证据摘要。
4. 在「知识管理」上传一篇无敏感信息的 Markdown 文档，完成审核与发布。等待索引完成，在智能搜索中查找文档，再在文档知识库范围提问，对照引用与原文检查答案。模型生成和引用质量需单独验证。

## 维护与排错

```sh
python3 install.py status
python3 install.py stop
python3 install.py
```

重复运行复用本目录 .kh/state.json（0600）和独立项目卷，初次生成的密码和两个密钥均分别随机生成。安装器不载入已有 .env，也不在输出中展开命令环境。不要编辑密钥、复制运行中的安装目录启动另一项目或用相同项目名接管旧资源。Docker 管理员可见容器环境，主机和 Docker socket 必须可信。禁用容器日志驱动以减少凭据暴露，避免展示未脱敏的 inspect、config 或进程环境。

- 启动超时默认 360 秒。先执行 status 查看具体未就绪服务，检查 Docker 资源、架构仿真、磁盘、端口与防火墙。确认初始化文件可被容器用户读取，ES 宿主 vm.max_map_count 不低于 262144，并核对 IK 来源及校验值。依赖镜像或 IK 下载失败后在原目录重试。不要跳过校验或用其他标签替代。
- 后端依赖全部健康后执行数据库迁移。前端 `/healthz` 与代理的 `/api/health/redis` 应可用，后者 JSON 中 enabled 与 available 均应为 true。服务健康不保证模型可用。Mongo 初始化仅发生在新卷，root 与应用密码必须不同，出现部分初始化时先诊断并恢复一致备份，换密码不会自动修复库内账号。
- 仅支持新装或已完成 `2026092000000-GenericPlatformAdmin` 的可信历史库。历史库只能先在原可信环境核对 TypeORM migrations 表中 `GenericPlatformAdmin2026092000000` 的记录。未完成或未知时先用原版备份和升级。请勿挂接开发卷或以空卷覆盖旧库。
- 备份前用 stop 停止本项目写入，确认所有服务已停。对本项目全部命名卷及其 Docker 标签做一致性冷快照，另将整个安装目录（含隐藏 .kh、密钥、版本与校验清单）加密备份并测试恢复。卷后缀为 postgres、mongodb、mongoconfig、elastic、rabbitmq、redis、rustfs 和 repositories。必须保留项目名、卷名及归属标签。不要执行 down -v 或清理卷。丢失模型加密密钥会导致已保存的模型凭据无法解密。
- 升级前先在独立主机恢复演练。解压新版本到新目录，核对兼容性和制品，停止旧栈后安全迁移完整 .kh，保留原卷及归属，按新版指南导入并启动。若升级或迁移失败，停止新栈，恢复**同一时间点**的旧版完整目录、旧镜像和全部卷快照，重新启动核验登录、搜索、历史问答和附件。不要仅切换镜像或让两个版本同时写库。

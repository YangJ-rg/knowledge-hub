# Knowledge Hub 1.0.0-rc.2 公开镜像安装指南

适用于全新单机部署。从包含本指南的仓库版本生成独立安装目录。生成后不依赖源码、应用镜像归档、构建工具或 Docker Hub 登录。首次启动需要网络。使用前请确认对第三方依赖、插件和模型服务具有适用的使用授权，并阅读 LICENSE、NOTICE、THIRD_PARTY_NOTICES.md 及各镜像的许可材料。

## 准备工作

- 本地 Linux 容器引擎、Compose ≥ 2.24 和 Python ≥ 3.9。适用于 Linux 或 macOS，当前默认 Docker 上下文应连接本机 Unix socket。安装器只取默认上下文的 Unix socket 地址，忽略环境中的 DOCKER_HOST、DOCKER_CONTEXT、DOCKER_CONFIG 和 COMPOSE_FILE。确认默认引擎是预期的本机引擎后再使用。应用镜像为 linux/amd64，ARM 主机需启用兼容仿真。建议 Docker 可用内存至少 8 GB，磁盘至少留出 20 GB。
- 首次安装端口 39830 需空闲，只有前端映射到回环地址。多实例请隔离浏览器主机名或浏览器配置，同一主机不同端口可能共享 Cookie。
- 请使用可信的完整仓库版本。可用 Git 执行 `git clone https://github.com/YangJ-rg/knowledge-hub.git` 和 `cd knowledge-hub`。请确认检出的版本已包含 `deploy/public/registry/prepare.py`。以下首次安装命令从仓库根目录执行。如果已在独立运行目录中看到本指南及 `install.py`，直接按下文「重试与维护」操作。

## 首次安装

```sh
python3 deploy/public/registry/prepare.py --install
```

默认运行目录为 `$HOME/knowledge-hub-rc2`。准备程序只复制明确列出的十个文件，包括共用安装器、两份初始化脚本、许可和指南，并将 Compose 中的两个应用引用固定为已验远端摘要。目录权限为 0700。准备程序拒绝覆盖已有目标，也拒绝在源码仓库内生成运行目录。不要直接从仓库执行 `install.py` 或裸 Compose 命令。

与 RC1 共存时，使用空闲端口，例如 `python3 deploy/public/registry/prepare.py --install --port 39832`。此时访问 http://127.0.0.1:39832/，首次安装中断后在生成的目录用 `python3 install.py --port 39832` 重试。两版分别使用自己的状态、卷及项目，无自动迁移。

如果已从可信渠道取得独立部署包和同名校验文件，可从下载目录安装。当前 GitHub 预发行附件待发布。

```sh
shasum -a 256 -c deploy-v1.0.0-rc.2.tar.gz.sha256 &&
mkdir -m 700 "$HOME/knowledge-hub-rc2" &&
tar -xzf deploy-v1.0.0-rc.2.tar.gz -C "$HOME/knowledge-hub-rc2" &&
cd "$HOME/knowledge-hub-rc2" &&
python3 install.py
```

**可选的分步安装**。自定义端口、项目名、插件或外部解析服务时，先选择私有且已存在的父目录，指定一个尚不存在的子目录。以下示例与默认安装二选一。

```sh
python3 deploy/public/registry/prepare.py --output "$HOME/knowledge-hub-demo" &&
cd "$HOME/knowledge-hub-demo" &&
python3 install.py --project khdemo01 --port 39839 --timeout 600
```

项目名默认随机，也可指定以 kh 开始的 5 至 30 位小写字母和数字。超时参数控制容器健康等待秒数，不包括下载时间。自定义安装后，下文请相应替换目录和端口。

## 安装器如何取得依赖

release.json 记录版本、架构、应用标签和远端摘要。后端与前端分别对应 `docker.io/yangjia8620/knowledge-hub:backend-1.0.0-rc.1`、`docker.io/yangjia8620/knowledge-hub:frontend-1.0.0-rc.2`。安装器创建临时空 Docker 配置，首次安装按 `仓库@sha256` 固定摘要匿名拉取应用，不覆盖已有同名标签。Compose 使用 `--pull never --no-build`。禁止自行把清单摘要替换为本地镜像 ID。

启动还需要 compose.yaml 锁定的 PostgreSQL/pgvector、MongoDB、RabbitMQ、Redis、RustFS 和官方 Elasticsearch 8.17.0。已缓存且摘要匹配时可以复用这些基础镜像。若 Docker Hub 匿名限流，稍后回到原目录重试。请勿通过修改镜像地址或禁用校验绕过错误。

安装器从 https://release.infinilabs.com/analysis-ik/stable/elasticsearch-analysis-ik-8.17.0.zip 获取 IK，或使用 `--ik /path/to/ik.zip` 传入同一文件。SHA-256 为 `8426e752b16efacc13a7098ca84b08a61a163d1778570697636f45efeffe4c1a`，来自上游 HTTPS 下载样本和版本核对，未取得独立签名。ES 从只读挂载再次校验并安装插件。请预先确认插件授予的权限和许可。运行目录的十个部署文件不含镜像、IK、MinerU、模型或原始运行数据。

## 注册与验证

1. 访问 http://127.0.0.1:39830/ 并注册登录，确认账号已激活。没有预置管理员。
2. 在安装目录执行 `python3 install.py --admin 已注册用户名`，使用实际用户名替换占位文字。该操作只向指定激活用户授予全局平台管理员角色，重复执行不会重复创建授权。权限缓存最长 60 秒，必要时等待后重新登录。
3. 管理员进入「AI智能问答 → 模型配置」，为向量模型和回答模型分别填写可信的 OpenAI 兼容地址、模型名和密钥。向量模型须支持 1024 维 embeddings，回答模型需支持结构化意图结果及流式 chat/completions。容器内的 localhost 指向容器本身。确认模型服务的访问许可、费用与数据处理条件后再导入文档。
4. 在「知识管理」上传一份非敏感 Markdown 或 Excel。管理员在「审核工作台」审核通过后，由提交人到「我的文档」手动发布，再预览并核对解析内容。当前版本打开未发布草稿可能返回 404 并停在加载状态，请先核对上传及审核状态，勿重复上传。待索引完成后在文档范围提问，展开引用核对原文。服务健康不代表模型可用，未配置模型可能无法构建向量索引或生成完整回答。
5. 需要外部 MinerU 时可在首次安装加 `--mineru https://mineru.example.org`，请换成可从后端访问且已获授权的服务地址，不要在 URL 中放凭据。默认关闭 MinerU、图谱、外部 OCR、Mem0、Langfuse、重排和 Codex 工作进程。RustFS 在内部保存原件和图片，未开放对外下载域名。

## 重试与维护

看到“运行目录已就绪”后，若安装中途退出或连接超时，请先排查原因，直接从运行目录恢复。首次使用自定义参数且尚未生成状态文件时，重试要带上相同参数。若准备阶段就失败，检查目录是否完整。请保留任何已有安装及数据，使用另一个新目录重新准备。

```sh
cd "$HOME/knowledge-hub-rc2" && python3 install.py
```

在运行目录中查看状态、停止、再启动。停止前先暂停写入并等待任务完成。模拟架构下停机可能耗时约两分钟，后端和 Redis 曾因超时强制退出，不能将停止成功视为所有写入已落盘的保证。

```sh
python3 install.py status
python3 install.py stop
python3 install.py
```

重复启动沿用 .kh/state.json 和本项目命名卷，未缺失镜像时复用本地摘要。需要再次联系镜像仓库时运行 `python3 install.py --refresh`。只在安装目录使用安装器，它会绑定明确的项目、Compose 文件和配置。不要执行裸 Compose 命令，不要将已运行目录复制后并发启动。安装器不读取项目 .env，各项初始口令及密钥随机独立生成，.kh 和 state.json 分别使用 0700 和 0600。Docker 管理员可读容器环境，须保护主机和 Docker socket。容器禁用日志收集，避免共享未脱敏的环境和诊断信息。

启动超时默认 360 秒。先查看 status，检查资源、架构仿真、镜像下载、IK 校验、挂载文件可读性和端口占用。检查 ES 主机 vm.max_map_count 至少为 262144。数据库健康后执行迁移。前端 /healthz 和 /api/health/redis 应可用，后者返回的 enabled 与 available 均应为 true。网络失败后在原目录重试。若首次初始化部分完成，先核对实际数据库状态，切勿重置密钥或删除有数据的卷。

## 备份与升级

仅支持全新安装或已完成 2026092000000-GenericPlatformAdmin 的可信历史库。历史库应先由原可信环境核对 TypeORM migrations 表中的 GenericPlatformAdmin2026092000000 记录。未完成或状态未知时先用可信原版备份并升级。空卷初始化不会迁移旧数据，也不会重置已有 MongoDB 账号。

备份前暂停写入，核对队列、outbox 及在途任务，然后执行 stop 并确认项目已停。按源码中的 `deploy/public/BACKUP_RESTORE.md` 在同一个停机窗口备份全部八个卷及完整安装目录，保留项目、卷、归属标签和 .kh 中的模型加密密钥。停机异常时先排查，再制作一致性冷备份。

先在独立主机演练恢复。升级时确认兼容性并用新版准备程序在新目录生成文件（不加 `--install`），停旧栈后安全迁移完整 .kh，沿用原有卷与标签，按新版指南启动。若升级或迁移失败，停止新版并恢复同一时间点的旧版安装目录、镜像和全部卷快照。检查用户、搜索、问答和附件，严禁两个版本同时写库。

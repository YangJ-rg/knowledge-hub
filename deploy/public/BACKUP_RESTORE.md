# 独立 Docker 部署的冷备份与恢复

本流程适用于由 `install.py` 管理的单机实例。使用同一时间点的完整安装目录和八个卷。单独复制数据库、运行中的卷或应用镜像均无法恢复整个实例。

## 停止写入并记录恢复点

1. 从原安装目录记录安装版本、固定镜像引用、平台、本机引擎和 Compose 版本。记录同一项目的八个卷名、卷驱动和归属标签。只查询所需字段，避免把容器环境、模型密钥或连接串写进报告。
2. 通知使用者退出，暂停上传、审核发布、评估、模型配置及其他写入。停用该实例的外部上传、定时调用方和连接器。等待现有任务完成，检查 RabbitMQ 工作队列与重试队列的 ready 和 unacknowledged 数量，并核对 PostgreSQL outbox 和应用内排队或运行中的任务。可在本机引擎使用 `docker exec <本项目的 RabbitMQ 容器> rabbitmqctl list_queues name messages_ready messages_unacknowledged`。应明确登记有意保留的死信、延迟任务及失败记录。即使队列暂时为空，也要核对 outbox 和应用状态。
3. 执行 `python3 install.py stop` 和 `python3 install.py status`。确认全部停止且没有其他容器可写这八个卷。若停机报异常、出现 137、还有在途写入或排队状态不明，请保留原卷，先在原目录恢复服务、等任务稳定并重新停机。未经验证的强制停止快照不要标记为可恢复的一致性冷备份。

## 复制同一恢复点

在全部停止期间完成以下两部分，并为归档生成 SHA-256 清单。归档须放在受保护的加密介质或经批准的加密备份存储，访问仅限恢复人员。不要储存未加密的副本。

| 卷后缀 | 数据 |
|---|---|
| `postgres` | 账号、权限、业务记录、加密模型配置及 outbox |
| `mongodb`、`mongoconfig` | MongoDB 内容、索引与配置 |
| `rabbitmq` | 持久队列、消息和 broker 状态 |
| `redis` | AOF、快照及 Redis 数据 |
| `elastic` | 搜索和向量索引 |
| `rustfs` | 对象和原始文件 |
| `repositories` | 克隆的代码仓及其数据 |

- 复制整个安装目录，包含隐藏的 `.kh`、状态文件、完成标记、IK、清单与初始化文件。保留 `.kh` 的 0700 和 `state.json` 的 0600。恢复时要使用同一份状态文件。它保存模型配置加密密钥、JWT 密钥、数据库和对象存储凭据，重新生成会破坏恢复后的登录或模型配置。
- 优先使用支持元数据的卷快照。若用归档，对每个卷分别归档整个根目录，保留数字 UID/GID、权限、软硬链接和存储驱动所需的扩展属性。使用可信且固定摘要的工具镜像，禁止网络和 Docker socket，原卷以只读方式挂载。可用下列 GNU tar 命令作为模板，变量需设为已核对的卷名、固定工具镜像及加密备份目录。

```sh
umask 077
docker run --rm --network none --mount "type=volume,src=$KH_BACKUP_VOLUME,dst=/source,readonly" \
  --entrypoint tar "$KH_BACKUP_TOOL" --numeric-owner --xattrs --acls -C /source -cpf - . \
  > "$KH_BACKUP_DIR/$KH_BACKUP_VOLUME.tar"
```

确认每一步成功后才生成清单。备份目录与原安装目录应分开，工具镜像及归档同样需要校验。RabbitMQ 使用固定主机名，恢复时应沿用原 Compose 配置，否则旧 broker 状态可能不会被加载。消息在故障后可能重投，不能从此流程推断任务恰好执行一次。

## 在独立引擎恢复并验收

1. 选择隔离的 Linux 容器引擎。原项目名和卷名必须可用，确认没有同名容器、卷或网络，原安装端口在恢复主机可用。不要在正在使用该项目的引擎上覆盖卷。检查归档校验和，再还原匹配版本的完整安装目录和私有权限。
2. 用原名称及驱动建立八个空卷，保留记录中的标签，包括 `com.docker.compose.project`、`com.docker.compose.volume` 和 `io.knowledgehub.install`。归属标签取自加密备份内的记录，不写进共享日志。任何卷已存在都应停止并重新选隔离引擎。逐一恢复同名归档到各空卷。对于上面的 GNU tar 格式，核实归档来源后，在受保护终端用同一工具镜像和 `--numeric-owner --same-owner --same-permissions --xattrs --acls -C /destination -xpf -`，从标准输入读入归档并将目标卷挂载到 `/destination`。所有卷写入成功后才启动。
3. 在恢复目录运行 `python3 install.py`，再运行 `python3 install.py status`。检查八项健康。不要给恢复库再次执行初始化或授予额外权限。
4. 用原合成管理员与普通账号登录，核对授权和拒绝行为、已发布文档及附件、搜索命中、向量索引状态、历史问答引用和代码仓。用隔离的模拟模型端点验证已保存密钥仍能正常调用，测试记录只写是否成功。核对队列、outbox 和任务状态，观察是否有重复副作用。再次停启，确认同一卷和实例状态正常。两套实例并行时，隔离生产连接和写入以避免重复处理。

### 跨引擎恢复

在源和目标各自的主机上执行对应命令。安装器只连接默认本机 Unix socket。分别确认物理主机与目标 Docker 引擎后再运行，避免把恢复卷写回源引擎。只通过加密介质转移归档、清单及完整安装目录。校验目标能取得匹配版本的应用和所有基础镜像，满足卷驱动及数字 UID/GID 要求。首次跨架构演练应保持相同容器平台及镜像摘要。若基础镜像在新架构上解析到不同平台，先记录配置摘要并单独验证持久格式兼容性。

在目标建卷前逐个执行 `docker volume inspect "$KH_RESTORE_VOLUME"`。仅在确认卷不存在且 Docker CLI 已连到目标本机引擎时创建。以下模板假定使用 Compose 的本地卷。标签值来自加密备份，不开启 shell 跟踪。

```sh
docker volume create --driver local \
  --label "com.docker.compose.project=$KH_RESTORE_PROJECT" \
  --label "com.docker.compose.volume=$KH_RESTORE_SUFFIX" \
  --label "io.knowledgehub.install=$KH_RESTORE_OWNER" "$KH_RESTORE_VOLUME"
docker run --rm -i --network none \
  --mount "type=volume,src=$KH_RESTORE_VOLUME,dst=/destination" \
  --entrypoint tar "$KH_BACKUP_TOOL" --numeric-owner --same-owner --same-permissions \
  --xattrs --acls -C /destination -xpf - < "$KH_BACKUP_DIR/$KH_RESTORE_VOLUME.tar"
```

任何归档恢复失败都先停止。保留源备份，在另一套空目标重新恢复。还原安装目录时只调整目标宿主文件的所有者以符合运行账号，保留归档中数据库与对象卷文件的数字 UID/GID。

### 存在未补投 outbox 时

1. 先停外部写入。在隔离验收中通过应用的正常发布失败路径产生至少一条待补投合成任务。生产备份只登记自然存在的待投记录。记录同一业务 ID 对应的 outbox ID、状态、尝试次数和下一次重试时间。按状态汇总可用 `SELECT status, count(*) FROM kh_mq_outbox GROUP BY status ORDER BY status;`。状态 0 为待投，1 为已投，2 为失败。避免导出 payload 或原始诊断到普通日志。
2. 正常停机后备份。恢复八卷后，先在隔离目标仅启动 PostgreSQL 和 RabbitMQ 进行只读核账，再启动后端。使用原安装状态及其权限保护，依测试环境原有的 Compose 运维方式只启动这两项服务，避免打印环境变量。核对数据库中原记录、重试时间及 RabbitMQ 就绪与未确认计数，避免把快照前已补投的消息误判为恢复漏投。测试用待投记录应在快照后核账时仍为 0。
3. 启动完整实例后等到记录到期并观察补投。通过同一 outbox ID 观察由 0 转为 1、RabbitMQ 消息有后续消费、下游业务达到预期状态。已投和已耗尽记录应保持原状态，已耗尽记录需要按故障原因人工处理。发现重复发布、重试耗尽或队列与业务状态不符时暂停放行，保留证据。禁止批量重置状态或清空队列。
4. 补投依赖运行版本的 confirm 和消费者行为。覆盖 broker 确认与数据库状态更新之间可能重投的情况，按业务 ID 检查重复副作用。切换到恢复实例前保持源实例停机，确保同一恢复点只有一个实例消费任务。

## 停机诊断和待验范围

- 退出码 137 表示进程以 SIGKILL 结束的常见情形，单凭该数字不能确定是 Docker 超时、内存不足还是人工操作。测试应记录每个阶段耗时、`ExitCode`、`OOMKilled` 和限该项目的 stop/kill 事件，并对照空闲与有限在途任务两种场景。143 是 SIGTERM 的常见退出码，也应结合日志确认是否走过应用清理。
- Redis 改由 init 转发信号，shell 使用重定向后直接 exec Redis。后端镜像需要从本次源码重建，才能启用 Nest 的停机钩子。公开 RC1/RC2 的既有摘要不会自动获得后端源码变更。安装器分阶段停入口、后端和依赖，并对异常退出返回失败。
- 对照旧版与候选分别测试原生 amd64 和 ARM 仿真，能使用哪种宿主以测试团队实际环境为准。尚不能承诺长时间负载下无限等待任务完成、运行中跨服务一致快照、跨版本恢复或真实模型兼容性。

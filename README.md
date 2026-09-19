# Knowledge Hub Docker 部署说明

## 统一环境变量配置

项目根目录的 `.env` 是唯一的运行时环境变量文件。后端、前端开发服务器、数据库迁移、维护脚本和 Docker Compose 都会读取该文件。请勿在 `knowledge-hub-backend` 或 `knowledge-hub-frontend` 中创建额外的 `.env` 文件。

直接在宿主机开发时，`MONGO_URI`、`RABBITMQ_URL` 等变量使用宿主机地址。Docker Compose 会将对应的 `*_CONTAINER_*` 变量映射为 Docker 服务名，因此同一份根目录 `.env` 可以同时支持宿主机开发和容器部署。

根目录 Compose 项目集成了前端、后端应用镜像以及所需的基础设施服务。前端和后端分别运行在独立容器中，但都通过根目录的同一个多阶段 `Dockerfile` 构建。由于项目在 Elasticsearch 官方镜像中额外安装了 IK 中文分词插件，因此 Elasticsearch 使用单独的自定义镜像。

## 准备配置

在项目根目录执行：

```bash
cp .env.example .env
```

将 `.env` 中所有 `replace-*` 占位值替换为真实配置。至少需要完成以下操作：

- 将 `JWT_SECRET` 设置为长度不少于 32 个字符的随机密钥。
- 使用 `openssl rand -hex 32` 生成 `LANGFUSE_ENCRYPTION_KEY`。
- 修改所有数据库、缓存、消息队列和对象存储密码。
- 保持宿主机连接地址及其对应的 `*_CONTAINER_*` 容器连接地址使用相同的账号和密码。
- 如果 URL 密码中包含保留字符，需要对密码部分进行百分号编码。

## 本地构建与启动

根目录 Compose 使用了 `include` 功能，因此要求 Docker Compose 版本不低于 2.20。

```bash
pnpm run docker:build
pnpm run docker:up
```

启动完成后访问：

```text
http://localhost:8080
```

前端会将 `/api/*` 请求代理到后端，并支持流式响应。后端容器启动时会自动执行 PostgreSQL 数据库迁移；只有在迁移由独立发布任务管理时，才应设置 `RUN_MIGRATIONS=false`。

常用命令：

```bash
# 检查最终生成的 Compose 配置
pnpm run docker:config

# 持续查看前端和后端日志
pnpm run docker:logs

# 停止并移除当前 Compose 容器
pnpm run docker:down
```

默认部署会启动应用、核心基础设施、MinerU 和 Langfuse。管理工具和 Mem0 仍通过 Compose profiles 按需启用：

```bash
# PostgreSQL、MongoDB 和 Elasticsearch 管理界面
docker compose --profile admin up -d

# Mem0 长期记忆服务
docker compose --profile mem0 up -d
```

## 推送应用镜像到 Docker Hub

首先登录 Docker Hub：

```bash
docker login
```

当前 Docker Hub 套餐使用一个私有仓库，并通过不同标签保存后端、前端、带 IK 中文分词插件的 Elasticsearch 和 MinerU 镜像。当前发布使用的 Linux AMD64 镜像为：

```bash
yangjia8620/knowledge-hub-backend:backend-2026.09.19
yangjia8620/knowledge-hub-backend:frontend-2026.09.19
yangjia8620/knowledge-hub-backend:elasticsearch-8.17.0-ik
yangjia8620/knowledge-hub-backend:mineru-2026.09.19
```

如需发布新版本或同时支持 AMD64、ARM64，可指定新标签后使用项目脚本：

```bash
KNOWLEDGE_HUB_BACKEND_IMAGE=yangjia8620/knowledge-hub-backend:backend-<version> \
KNOWLEDGE_HUB_FRONTEND_IMAGE=yangjia8620/knowledge-hub-backend:frontend-<version> \
KNOWLEDGE_HUB_ELASTICSEARCH_IMAGE=yangjia8620/knowledge-hub-backend:elasticsearch-8.17.0-ik-<version> \
KNOWLEDGE_HUB_MINERU_IMAGE=yangjia8620/knowledge-hub-backend:mineru-<version> \
pnpm run docker:push
```

## 服务器部署

该仓库为私有仓库，因此服务器需要先登录 Docker Hub：

```bash
docker login --username yangjia8620
```

建议输入只具备读取权限的 Docker Hub Personal Access Token，而不是账号密码。然后在服务器根目录 `.env` 中配置上述四个镜像名称，再执行：

```bash
pnpm run docker:pull
docker compose up -d --no-build
```

Mem0 仍包含需要根据项目源码构建的可选镜像。启用该服务时，需要在部署服务器上进行构建：

```bash
docker compose --profile mem0 up -d --build
```

## 持久化数据

默认情况下，数据库、缓存、对象存储、模型缓存和代码仓库等持久化数据保存在：

```text
knowledge-hub-backend/volumes
```

该路径与之前后端目录内的 Compose 部署保持兼容。如果服务器需要将数据保存在其他磁盘或目录，可以在根目录 `.env` 中设置：

```dotenv
DOCKER_VOLUME_DIRECTORY=/path/to/knowledge-hub-data
```

请确保目标目录具备足够的磁盘空间，并允许 Docker 进程读写。

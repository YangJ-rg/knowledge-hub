# 贡献指南

感谢对 Knowledge Hub 的贡献。本项目采用 Apache License 2.0；提交 Pull Request 即表示你有权提交该内容，并同意在该许可证下贡献。

## 开始前

1. 阅读根目录 [README](README.md)、[SECURITY.md](SECURITY.md) 和相关模块 README。
2. 不要在 Issue 或 Pull Request 中提交 `.env`、访问令牌、密码、个人数据、客户文档、生产日志或数据库导出。
3. 安全漏洞请遵循 [SECURITY.md](SECURITY.md)，不要公开披露。
4. 大型功能、数据模型变更、权限模型变更或新增外部服务前，先创建 Issue 说明目标与兼容性影响。

## 开发与验证

```bash
cp .env.example .env
pnpm run install:all
pnpm run start
pnpm --dir knowledge-hub-backend run build
pnpm --dir knowledge-hub-frontend run lint
pnpm --dir knowledge-hub-frontend run test
pnpm run open-source:check
```

按变更范围补充后端单测、前端 Vitest 测试、迁移和文档。涉及授权、搜索、图谱、MCP、聊天或记忆时，必须验证普通用户不能读取、修改、删除、配置或调用未获授权资源。

## Pull Request 要求

- 描述行为变化、验证方式、迁移步骤及回滚影响。
- 保持提交聚焦，避免无关格式化或提交构建产物。
- 新增环境变量时只更新 `.env.example`，不提交真实值；说明默认值、用途和安全影响。
- 新增或更新第三方代码、素材、模型或镜像时，说明来源、版本、许可证和再分发条件，并更新 `THIRD_PARTY_NOTICES.md`。
- 变更 API、权限或界面流程时同步更新相应 README 或应用内说明文档。

## 代码约定

沿用所在模块的现有风格和抽象。权限校验必须在后端完成；前端菜单、按钮和查询参数只服务于用户体验，不能作为访问控制手段。不要通过用户可控参数扩大数据范围，默认采用拒绝访问或最小权限策略。

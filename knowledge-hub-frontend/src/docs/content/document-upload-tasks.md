# 文档上传任务与刷新恢复

## 目标

文件上传、解析和文档保存可能持续较长时间。前端内存状态会在刷新后丢失，因此上传状态由 Postgres 表 `kh_document_upload_task` 持久化，知识管理的文档区重新进入时可恢复最近任务。

## 完整流程

```mermaid
sequenceDiagram
    participant UI as 知识管理文档区
    participant API as 文档接口控制器（DocumentController）
    participant DB as 任务状态数据库（PostgreSQL）
    participant Parser as 文件解析服务（FileParserService）
    participant Storage as 原文件与资源存储（RustFS）

    UI->>API: POST /documents/upload-tasks
    API->>DB: 创建 uploading (15%) 任务
    API-->>UI: 返回 uploadTaskId
    UI->>API: POST /documents/upload/parse (file + uploadTaskId)
    API->>DB: 暂存完整文件并更新 parsing (45%)
    API->>Parser: 解析文件
    Parser-->>API: Markdown、块和资源
    API->>DB: 更新 saving (80%)
    API->>Storage: 保存原文件和草稿文档
    API->>DB: 更新 success (100%) 与 documentId
    API-->>UI: 返回创建结果

    loop 存在活动任务时每 2.5 秒
        UI->>API: GET /documents/upload-tasks?userId=...
        API-->>UI: 返回最近任务
    end
```

解析、原文件存储或文档创建发生异常时，任务会更新为 `failed`，并记录可展示的 `errorMessage`。完整文件收到后，后端在 PostgreSQL 的 kh_upload_checkpoint 中暂存文件及上传参数，任务成功或失败时删除暂存记录。服务每 10 秒检查一次中断任务，30 秒未续租后可接管并从头解析，最多自动接管 3 次。草稿和任务完成状态在同一笔 PostgreSQL 事务中提交。

文件尚未传完时，后端无法从部分内容恢复。上传阶段超时 15 分钟或旧版解析、保存任务缺少暂存文件超过 1 分钟后，页面会提示重新上传。已由后续上传替代的旧任务标记为 superseded。

## 接口

### 创建上传任务

`POST /documents/upload-tasks`

```json
{
  "fileName": "季度报告.pdf",
  "fileSize": 102400,
  "contentType": "application/pdf",
  "userId": "10001"
}
```

文件大小必须在 1 字节到 50 MB 之间。响应为完整任务对象，前端取其中的 `id` 作为 `uploadTaskId`。

### 上传并解析

`POST /documents/upload/parse`，请求类型为 `multipart/form-data`：

- `file`: 文件内容，必填。
- `uploadTaskId`: 创建任务接口返回的 ID，使用状态跟踪时必填。
- `createBy`: 当前用户 ID，必须与任务的 `userId` 一致。
- 其余字段沿用 `UploadParseDto`。

为兼容其他调用方，未传 `uploadTaskId` 时接口仍可直接完成上传和建档，但不会产生可恢复的任务状态。

### 查询上传任务

`GET /documents/upload-tasks?userId=10001`

响应返回当前用户最近 20 条任务：

```json
{
  "items": [
    {
      "id": "c37dc27e-1111-4222-8333-12a4ca9c98ad",
      "fileName": "季度报告.pdf",
      "fileSize": 102400,
      "status": "parsing",
      "progress": 45,
      "documentId": null,
      "errorMessage": null,
      "createdAt": "2026-08-17T03:00:00.000Z",
      "updatedAt": "2026-08-17T03:00:02.000Z"
    }
  ]
}
```

### 重新上传失败任务

`POST /documents/upload-tasks/:id/retry`

请求体与创建上传任务相同。接口只接受当前用户的 `failed` 任务，会更新重新选择的文件信息、清空错误并将任务重置为 `uploading`。随后客户端继续使用原任务 ID 调用 `/documents/upload/parse`。

### 删除上传任务记录

`DELETE /documents/upload-tasks/:id?userId=10001`

只允许任务所属用户删除 `success` 或 `failed` 记录，处理中任务不能删除。

## 状态定义

| 状态 | 进度 | 含义 |
| --- | ---: | --- |
| `uploading` | 15% | 任务已创建，客户端正在发送文件 |
| `parsing` | 45% | 服务端已接收文件并正在解析 |
| `saving` | 80% | 解析完成，正在保存文件和草稿文档 |
| `success` | 100% | 文档创建成功，任务包含 `documentId` |
| `failed` | 100% | 上传、解析或保存失败，任务包含 `errorMessage` |

## 前端行为

- 知识管理文档区进入时立即加载任务，刷新页面后状态仍可见。
- 有活动任务时每 2.5 秒静默轮询；没有活动任务时停止轮询。
- 任务从活动状态变为成功时自动刷新文档列表。
- 面板优先展示活动任务，再展示失败任务，最多展示 5 条。
- 成功任务会立即从面板移除并刷新文档列表，失败任务继续展示错误原因。
- 失败任务支持重新选择文件上传，也可以在确认后删除记录。
- 没有可展示任务时显示“暂无数据”空状态插图。

## 部署

发布后先执行数据库迁移：

```bash
pnpm run migration:run
```

迁移文件为 `src/migrations/2026081703000-DocumentUploadTask.ts`。

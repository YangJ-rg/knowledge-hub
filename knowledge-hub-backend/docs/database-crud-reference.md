# Knowledge Hub 数据库 CRUD 语句手册

> 生成依据：当前 PostgreSQL 运行实例、TypeORM 迁移、Elasticsearch Mapping，以及 Neo4j 图谱同步代码。更新时间：2026-09-11。

## 1. 使用约定与安全边界

- PostgreSQL 示例中的 `:id`、`:user_id` 等为“命名绑定参数”，请通过 TypeORM、数据库客户端或 IDE 参数面板传值，不要直接拼接用户输入。
- UUID、雪花 ID、密码哈希、模型密钥密文应由应用层生成。`password_hash` 不能保存明文密码，`api_key_cipher` 不能保存明文 API Key。
- `kh_document`、`kh_chat_session`、`kh_user_memory`、`kh_evaluation_case` 使用软删除；查询时必须带对应的未删除条件。
- 删除文档或代码库不能只执行 PostgreSQL `DELETE`：还需要同步清理 Elasticsearch、Neo4j、MongoDB/对象存储或代码工作区。生产环境应调用项目服务接口，本文删除语句主要用于排障和数据修复。
- Elasticsearch 示例使用 Kibana Dev Tools 语法；通过 `curl` 调用时需要补充认证头。`refresh=true` 适合调试，不建议在高吞吐批量写入时逐条使用。
- Neo4j 的 `DETACH DELETE` 会同时删除节点关联的全部关系。执行删除前应先运行对应查询确认影响范围。

## 2. 数据存储分工

| 存储 | 项目数据 | 标识 |
| --- | --- | --- |
| PostgreSQL | 文档元数据、用户、RBAC、会话、记忆、代码元数据、评估、审计和消息补偿 | 28 张 `kh_*` 表 |
| Elasticsearch | 文档级全文索引、子块向量/关键词索引、父块上下文索引 | `kh_document`、`kh_chunk`、`kh_parent_chunk` |
| Neo4j | 文档结构图谱、实体关系图谱、代码调用图谱 | Document/Chunk/Entity/CodeSymbol 等节点及其关系 |

---

## 3. PostgreSQL CRUD

### 3.1 用户、角色与权限

#### `kh_user`：平台注册用户

```sql
-- 增：password_hash 必须是应用生成的安全哈希。
INSERT INTO kh_user (id, username, password_hash, display_name, email, status)
VALUES (:id, :username, :password_hash, :display_name, :email, 'active')
RETURNING id, username, display_name, email, status, created_at;

-- 查
SELECT id, username, display_name, email, status, token_version, created_at, updated_at
FROM kh_user
WHERE (:keyword IS NULL OR username ILIKE '%' || :keyword || '%' OR display_name ILIKE '%' || :keyword || '%')
ORDER BY created_at DESC
LIMIT :limit OFFSET :offset;

-- 改
UPDATE kh_user
SET display_name = :display_name, email = :email, updated_at = NOW()
WHERE id = :id
RETURNING id, username, display_name, email, status, updated_at;

-- 删（业务上采用禁用，并使旧 Token 失效）
UPDATE kh_user
SET status = 'disabled', token_version = token_version + 1, updated_at = NOW()
WHERE id = :id
RETURNING id, status, token_version;
```

#### `kh_role`：角色

```sql
INSERT INTO kh_role (id, code, name, description, enabled, is_system)
VALUES (:id, :code, :name, :description, TRUE, FALSE)
RETURNING *;

SELECT r.*, COUNT(rp.permission_id)::int AS permission_count
FROM kh_role r
LEFT JOIN kh_role_permission rp ON rp.role_id = r.id
WHERE (:enabled IS NULL OR r.enabled = :enabled)
GROUP BY r.id
ORDER BY r.is_system DESC, r.created_at;

UPDATE kh_role
SET name = :name, description = :description, enabled = :enabled, updated_at = NOW()
WHERE id = :id AND is_system = FALSE
RETURNING *;

DELETE FROM kh_role
WHERE id = :id AND is_system = FALSE
RETURNING id, code, name;
```

#### `kh_permission`：功能权限

```sql
INSERT INTO kh_permission (id, code, name, resource, action, description, enabled)
VALUES (:id, :code, :name, :resource, :action, :description, TRUE)
RETURNING *;

SELECT id, code, name, resource, action, description, enabled
FROM kh_permission
WHERE (:resource IS NULL OR resource = :resource)
  AND (:enabled IS NULL OR enabled = :enabled)
ORDER BY resource, action;

UPDATE kh_permission
SET name = :name, description = :description, enabled = :enabled
WHERE id = :id
RETURNING *;

-- 删（业务上采用禁用）
UPDATE kh_permission SET enabled = FALSE WHERE id = :id RETURNING *;
```

#### `kh_role_permission`：角色与权限关联

```sql
INSERT INTO kh_role_permission (role_id, permission_id)
VALUES (:role_id, :permission_id)
ON CONFLICT (role_id, permission_id) DO NOTHING
RETURNING *;

SELECT p.id, p.code, p.name, p.resource, p.action
FROM kh_role_permission rp
JOIN kh_permission p ON p.id = rp.permission_id
WHERE rp.role_id = :role_id AND p.enabled = TRUE
ORDER BY p.resource, p.action;

UPDATE kh_role_permission
SET permission_id = :new_permission_id
WHERE role_id = :role_id AND permission_id = :old_permission_id
RETURNING *;

DELETE FROM kh_role_permission
WHERE role_id = :role_id AND permission_id = :permission_id
RETURNING *;
```

#### `kh_user_role`：用户角色分配

```sql
INSERT INTO kh_user_role (id, user_id, role_id, scope_type, scope_id, expires_at)
VALUES (:id, :user_id, :role_id, COALESCE(:scope_type, 'global'), :scope_id, :expires_at)
ON CONFLICT (user_id, role_id, scope_type, (COALESCE(scope_id::text, ''))) DO NOTHING
RETURNING *;

SELECT ur.*, r.code AS role_code, r.name AS role_name
FROM kh_user_role ur
JOIN kh_role r ON r.id = ur.role_id
WHERE ur.user_id = :user_id
  AND (ur.expires_at IS NULL OR ur.expires_at > NOW())
ORDER BY ur.created_at DESC;

UPDATE kh_user_role
SET scope_type = :scope_type, scope_id = :scope_id, expires_at = :expires_at
WHERE id = :id
RETURNING *;

DELETE FROM kh_user_role WHERE id = :id RETURNING *;
```

#### `kh_document_acl`：文档细粒度 ACL

```sql
INSERT INTO kh_document_acl
  (id, document_id, principal_type, principal_id, role_id, permission_code, effect, expires_at, created_by, enabled)
VALUES
  (:id, :document_id, :principal_type, :principal_id, :role_id, :permission_code, :effect, :expires_at, :created_by, TRUE)
ON CONFLICT (document_id, principal_type, principal_id, permission_code)
DO UPDATE SET role_id = EXCLUDED.role_id, effect = EXCLUDED.effect,
              expires_at = EXCLUDED.expires_at, enabled = TRUE
RETURNING *;

SELECT * FROM kh_document_acl
WHERE document_id = :document_id
  AND enabled = TRUE
  AND (expires_at IS NULL OR expires_at > NOW())
ORDER BY created_at DESC;

UPDATE kh_document_acl
SET effect = :effect, expires_at = :expires_at, enabled = :enabled
WHERE id = :id
RETURNING *;

-- 删（业务上采用禁用）
UPDATE kh_document_acl SET enabled = FALSE WHERE id = :id RETURNING *;
```

#### `kh_rbac_audit_log`：权限操作审计

```sql
INSERT INTO kh_rbac_audit_log
  (id, operator_id, action, target_type, target_id, before_data, after_data, request_id, ip_address)
VALUES
  (:id, :operator_id, :action, :target_type, :target_id,
   CAST(:before_data AS jsonb), CAST(:after_data AS jsonb), :request_id, :ip_address)
RETURNING *;

SELECT * FROM kh_rbac_audit_log
WHERE (:operator_id IS NULL OR operator_id = :operator_id)
  AND (:target_type IS NULL OR target_type = :target_type)
ORDER BY created_at DESC
LIMIT :limit OFFSET :offset;

-- 审计日志原则上不可修改；仅允许合规修复请求标识。
UPDATE kh_rbac_audit_log SET request_id = :request_id
WHERE id = :id AND request_id IS NULL
RETURNING *;

-- 仅按审计留存策略清理。
DELETE FROM kh_rbac_audit_log WHERE created_at < :retention_before RETURNING id;
```

#### `kh_model_config`：模型配置

```sql
-- api_key_cipher 必须传入 AES-GCM 密文，不能保存明文 Key。
INSERT INTO kh_model_config (purpose, provider, api_key_cipher, base_url, model, enabled)
VALUES (:purpose, :provider, :api_key_cipher, :base_url, :model, :enabled)
ON CONFLICT (purpose) DO UPDATE
SET provider = EXCLUDED.provider,
    api_key_cipher = COALESCE(EXCLUDED.api_key_cipher, kh_model_config.api_key_cipher),
    base_url = EXCLUDED.base_url,
    model = EXCLUDED.model,
    enabled = EXCLUDED.enabled,
    updated_at = NOW()
RETURNING purpose, provider, base_url, model, enabled, updated_at;

SELECT purpose, provider, base_url, model, enabled,
       (api_key_cipher IS NOT NULL) AS api_key_configured, updated_at
FROM kh_model_config ORDER BY purpose;

UPDATE kh_model_config
SET model = :model, base_url = :base_url, enabled = :enabled, updated_at = NOW()
WHERE purpose = :purpose
RETURNING purpose, provider, base_url, model, enabled, updated_at;

DELETE FROM kh_model_config WHERE purpose = :purpose
RETURNING purpose, provider, model;
```

### 3.2 文档与索引构建

#### `kh_document`：文档元数据

```sql
INSERT INTO kh_document
  (id, title, content_id, summary, category_id, team_id, author_id, status,
   is_public, visibility, review_status, create_by, update_by)
VALUES
  (:id, :title, :content_id, :summary, :category_id, :team_id, :author_id, 0,
   FALSE, 'private', 'pending', :operator_id, :operator_id)
RETURNING *;

SELECT id, title, summary, category_id, author_id, status, review_status,
       review_comment, is_public, visibility, publish_time, created_at, updated_at
FROM kh_document
WHERE deleted = FALSE
  AND (:author_id IS NULL OR author_id = :author_id)
  AND (:status IS NULL OR status = :status)
ORDER BY updated_at DESC
LIMIT :limit OFFSET :offset;

UPDATE kh_document
SET title = :title, summary = :summary, tags = :tags,
    is_public = :is_public,
    visibility = CASE WHEN :is_public THEN 'public' ELSE 'private' END,
    permission_version = permission_version + 1,
    update_by = :operator_id, updated_at = NOW()
WHERE id = :id AND deleted = FALSE
RETURNING *;

-- 软删除；随后必须通过应用触发 ES、Neo4j、MongoDB 与对象存储清理。
UPDATE kh_document
SET deleted = TRUE, status = 0, permission_version = permission_version + 1,
    update_by = :operator_id, updated_at = NOW()
WHERE id = :id AND deleted = FALSE
RETURNING id, title, deleted;
```

#### `kh_document_upload_task`：上传任务

```sql
INSERT INTO kh_document_upload_task
  (id, user_id, file_name, file_size, content_type, status, progress)
VALUES (:id, :user_id, :file_name, :file_size, :content_type, 'pending', 0)
RETURNING *;

SELECT * FROM kh_document_upload_task
WHERE user_id = :user_id
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_document_upload_task
SET status = :status, progress = :progress, document_id = :document_id,
    error_message = :error_message, started_at = COALESCE(started_at, NOW()),
    finished_at = CASE WHEN :status IN ('success', 'failed') THEN NOW() ELSE finished_at END,
    updated_at = NOW()
WHERE id = :id
RETURNING *;

DELETE FROM kh_document_upload_task
WHERE id = :id AND status IN ('success', 'failed')
RETURNING *;
```

#### `kh_document_build_status`：多目标索引构建状态

```sql
INSERT INTO kh_document_build_status
  (id, document_id, target, action, pipeline_run_id, build_id, content_version, build_fingerprint, status, started_at)
VALUES
  (:id, :document_id, :target, :action, :pipeline_run_id, :build_id, :content_version, :build_fingerprint, 'running', NOW())
RETURNING *;

SELECT * FROM kh_document_build_status
WHERE document_id = :document_id
ORDER BY created_at DESC;

UPDATE kh_document_build_status
SET status = :status, finished_at = NOW(), duration_ms = :duration_ms,
    chunk_count = :chunk_count, block_count = :block_count,
    retry_count = :retry_count, error_message = :error_message, updated_at = NOW()
WHERE id = :id
RETURNING *;

DELETE FROM kh_document_build_status
WHERE finished_at < :retention_before AND status IN ('success', 'failed')
RETURNING id;
```

### 3.3 会话、问答、记忆和消息补偿

#### `kh_chat_session`：问答会话

```sql
INSERT INTO kh_chat_session (id, title, user_id)
VALUES (:id, :title, :user_id) RETURNING *;

SELECT * FROM kh_chat_session
WHERE user_id = :user_id AND deleted = FALSE
ORDER BY updated_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_chat_session
SET title = :title, last_message = :last_message,
    message_count = :message_count, qa_count = :qa_count, updated_at = NOW()
WHERE id = :id AND deleted = FALSE
RETURNING *;

-- 删（软删除）
UPDATE kh_chat_session SET deleted = TRUE, updated_at = NOW()
WHERE id = :id RETURNING *;
```

#### `kh_chat_message`：会话消息

```sql
INSERT INTO kh_chat_message
  (id, session_id, sequence_no, turn_id, role, content, citations, retrieval, metadata)
VALUES
  (:id, :session_id, :sequence_no, :turn_id, :role, :content,
   CAST(:citations AS jsonb), CAST(:retrieval AS jsonb), CAST(:metadata AS jsonb))
RETURNING *;

SELECT * FROM kh_chat_message
WHERE session_id = :session_id
ORDER BY sequence_no ASC LIMIT :limit OFFSET :offset;

UPDATE kh_chat_message
SET content = :content, citations = CAST(:citations AS jsonb),
    retrieval = CAST(:retrieval AS jsonb), metadata = CAST(:metadata AS jsonb)
WHERE id = :id
RETURNING *;

DELETE FROM kh_chat_message WHERE id = :id RETURNING *;
```

#### `kh_chat_context_snapshot`：上下文压缩快照

```sql
INSERT INTO kh_chat_context_snapshot
  (id, session_id, version, summary_text, structured_context,
   covered_through_sequence, source_message_count, source_token_count,
   summary_token_count, model, prompt_version)
VALUES
  (:id, :session_id, :version, :summary_text, CAST(:structured_context AS jsonb),
   :covered_through_sequence, :source_message_count, :source_token_count,
   :summary_token_count, :model, :prompt_version)
RETURNING *;

SELECT * FROM kh_chat_context_snapshot
WHERE session_id = :session_id
ORDER BY version DESC LIMIT 1;

UPDATE kh_chat_context_snapshot
SET summary_text = :summary_text, structured_context = CAST(:structured_context AS jsonb),
    summary_token_count = :summary_token_count
WHERE id = :id
RETURNING *;

DELETE FROM kh_chat_context_snapshot WHERE id = :id RETURNING *;
```

#### `kh_qa_record`：问答记录与反馈

```sql
INSERT INTO kh_qa_record
  (id, session_id, question, answer, citations, confidence,
   insufficient_evidence, retrieval, llm, langfuse_trace_id)
VALUES
  (:id, :session_id, :question, :answer, CAST(:citations AS jsonb), :confidence,
   :insufficient_evidence, CAST(:retrieval AS jsonb), CAST(:llm AS jsonb), :langfuse_trace_id)
RETURNING *;

SELECT * FROM kh_qa_record
WHERE session_id = :session_id
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_qa_record
SET feedback_rating = :feedback_rating, feedback_comment = :feedback_comment,
    feedback_created_at = NOW()
WHERE id = :id
RETURNING *;

DELETE FROM kh_qa_record WHERE id = :id RETURNING *;
```

#### `kh_user_memory`：长期用户记忆

```sql
INSERT INTO kh_user_memory
  (id, user_id, memory_type, content, summary, keywords, importance,
   confidence, source, source_session_id, source_message_ids, metadata, occurred_at)
VALUES
  (:id, :user_id, :memory_type, :content, :summary, CAST(:keywords AS jsonb),
   :importance, :confidence, :source, :source_session_id,
   CAST(:source_message_ids AS jsonb), CAST(:metadata AS jsonb), :occurred_at)
RETURNING *;

SELECT * FROM kh_user_memory
WHERE user_id = :user_id AND deleted = FALSE
  AND (:memory_type IS NULL OR memory_type = :memory_type)
ORDER BY importance DESC, updated_at DESC
LIMIT :limit OFFSET :offset;

UPDATE kh_user_memory
SET content = :content, summary = :summary, keywords = CAST(:keywords AS jsonb),
    importance = :importance, confidence = :confidence, updated_at = NOW()
WHERE id = :id AND deleted = FALSE
RETURNING *;

-- 删（软删除）
UPDATE kh_user_memory SET deleted = TRUE, updated_at = NOW()
WHERE id = :id RETURNING *;
```

#### `kh_mq_outbox`：发布失败补偿表

```sql
INSERT INTO kh_mq_outbox
  (id, exchange, routing_key, payload, context, status, attempts, next_retry_at)
VALUES
  (:id, :exchange, :routing_key, CAST(:payload AS jsonb), :context, 0, 0, NOW())
RETURNING *;

SELECT * FROM kh_mq_outbox
WHERE status IN (0, 2)
  AND (next_retry_at IS NULL OR next_retry_at <= NOW())
ORDER BY created_at ASC
FOR UPDATE SKIP LOCKED
LIMIT :batch_size;

UPDATE kh_mq_outbox
SET status = :status, attempts = attempts + 1,
    next_retry_at = :next_retry_at, last_error = :last_error,
    sent_at = CASE WHEN :status = 1 THEN NOW() ELSE sent_at END,
    updated_at = NOW()
WHERE id = :id
RETURNING *;

DELETE FROM kh_mq_outbox
WHERE status = 1 AND sent_at < :retention_before
RETURNING id;
```

### 3.4 代码库

#### `kh_code_repository`：代码仓库

```sql
INSERT INTO kh_code_repository
  (id, name, root_path, remote_url, branch_name, created_by,
   is_public, status, review_status)
VALUES
  (:id, :name, :root_path, :remote_url, :branch_name, :created_by,
   FALSE, 'pending', 'pending')
RETURNING *;

SELECT * FROM kh_code_repository
WHERE (:created_by IS NULL OR created_by = :created_by)
  AND (:status IS NULL OR status = :status)
ORDER BY updated_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_code_repository
SET name = :name, branch_name = :branch_name, is_public = :is_public,
    source_revision = source_revision + 1, updated_at = NOW()
WHERE id = :id
RETURNING *;

-- PostgreSQL 子表会级联删除，但 Neo4j 与代码工作区仍须由应用清理。
DELETE FROM kh_code_repository WHERE id = :id RETURNING *;
```

#### `kh_code_symbol`：代码符号

```sql
INSERT INTO kh_code_symbol
  (id, repository_id, relative_path, language, symbol_kind, name,
   qualified_name, start_line, end_line, signature, content, imports)
VALUES
  (:id, :repository_id, :relative_path, :language, :symbol_kind, :name,
   :qualified_name, :start_line, :end_line, :signature, :content, CAST(:imports AS jsonb))
RETURNING *;

SELECT * FROM kh_code_symbol
WHERE repository_id = :repository_id
  AND (:keyword IS NULL OR name ILIKE '%' || :keyword || '%' OR qualified_name ILIKE '%' || :keyword || '%')
ORDER BY relative_path, start_line LIMIT :limit OFFSET :offset;

UPDATE kh_code_symbol
SET signature = :signature, content = :content, start_line = :start_line,
    end_line = :end_line, imports = CAST(:imports AS jsonb)
WHERE id = :id
RETURNING *;

DELETE FROM kh_code_symbol WHERE id = :id RETURNING *;
```

#### `kh_code_relation`：代码调用关系

```sql
INSERT INTO kh_code_relation
  (id, repository_id, from_symbol_id, to_symbol_id, relation_type, confidence)
VALUES
  (:id, :repository_id, :from_symbol_id, :to_symbol_id, :relation_type, :confidence)
RETURNING *;

SELECT cr.*, fs.qualified_name AS from_symbol, ts.qualified_name AS to_symbol
FROM kh_code_relation cr
JOIN kh_code_symbol fs ON fs.id = cr.from_symbol_id
JOIN kh_code_symbol ts ON ts.id = cr.to_symbol_id
WHERE cr.repository_id = :repository_id
ORDER BY fs.qualified_name, ts.qualified_name;

UPDATE kh_code_relation
SET relation_type = :relation_type, confidence = :confidence
WHERE id = :id
RETURNING *;

DELETE FROM kh_code_relation WHERE id = :id RETURNING *;
```

#### `kh_code_evidence`：代码问答证据

```sql
INSERT INTO kh_code_evidence
  (id, qa_record_id, repository_id, source_revision, commit_sha,
   relative_path, language, symbol_kind, qualified_name,
   start_line, end_line, signature, content, score)
VALUES
  (:id, :qa_record_id, :repository_id, :source_revision, :commit_sha,
   :relative_path, :language, :symbol_kind, :qualified_name,
   :start_line, :end_line, :signature, :content, :score)
RETURNING *;

SELECT * FROM kh_code_evidence
WHERE qa_record_id = :qa_record_id
ORDER BY score DESC, relative_path, start_line;

UPDATE kh_code_evidence
SET score = :score, content = :content, commit_sha = :commit_sha
WHERE id = :id
RETURNING *;

DELETE FROM kh_code_evidence WHERE id = :id RETURNING *;
```

#### `kh_code_analysis_task`：常驻代码分析任务

```sql
INSERT INTO kh_code_analysis_task
  (id, repository_id, requested_by, instruction, status, progress)
VALUES
  (:id, :repository_id, :requested_by, :instruction, 'pending', 0)
RETURNING *;

SELECT * FROM kh_code_analysis_task
WHERE repository_id = :repository_id
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_code_analysis_task
SET status = :status, progress = :progress, stage = :stage,
    result = CAST(:result AS jsonb), error = :error,
    started_at = COALESCE(started_at, :started_at),
    finished_at = :finished_at, updated_at = NOW()
WHERE id = :id
RETURNING *;

DELETE FROM kh_code_analysis_task
WHERE id = :id AND status IN ('succeeded', 'failed', 'cancelled')
RETURNING *;
```

### 3.5 质量评估

#### `kh_evaluation_experiment`：评估实验

```sql
INSERT INTO kh_evaluation_experiment
  (id, name, description, status, dataset_name, default_mode, default_top_k, created_by)
VALUES
  (:id, :name, :description, 'draft', :dataset_name, :default_mode, :default_top_k, :created_by)
RETURNING *;

SELECT * FROM kh_evaluation_experiment
WHERE (:status IS NULL OR status = :status)
ORDER BY updated_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_evaluation_experiment
SET name = :name, description = :description, status = :status,
    default_mode = :default_mode, default_top_k = :default_top_k,
    revision = revision + 1, updated_at = NOW()
WHERE id = :id
RETURNING *;

-- 子表中部分外键没有 ON DELETE CASCADE，应先按 3.7 节顺序清理。
DELETE FROM kh_evaluation_experiment WHERE id = :id RETURNING *;
```

#### `kh_evaluation_case`：评估测试用例

```sql
INSERT INTO kh_evaluation_case
  (id, experiment_id, case_key, input, expected_output, metadata, enabled)
VALUES
  (:id, :experiment_id, :case_key, CAST(:input AS jsonb),
   CAST(:expected_output AS jsonb), CAST(:metadata AS jsonb), TRUE)
RETURNING *;

SELECT * FROM kh_evaluation_case
WHERE experiment_id = :experiment_id AND deleted_at IS NULL
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_evaluation_case
SET input = CAST(:input AS jsonb), expected_output = CAST(:expected_output AS jsonb),
    metadata = CAST(:metadata AS jsonb), enabled = :enabled, updated_at = NOW()
WHERE id = :id AND deleted_at IS NULL
RETURNING *;

-- 删（软删除）
UPDATE kh_evaluation_case SET deleted_at = NOW(), enabled = FALSE, updated_at = NOW()
WHERE id = :id RETURNING *;
```

#### `kh_evaluation_dataset_sync`：数据集同步记录

```sql
INSERT INTO kh_evaluation_dataset_sync (id, experiment_id, revision, status)
VALUES (:id, :experiment_id, :revision, 'queued') RETURNING *;

SELECT * FROM kh_evaluation_dataset_sync
WHERE experiment_id = :experiment_id
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_evaluation_dataset_sync
SET status = :status, created_count = :created_count,
    updated_count = :updated_count, deleted_count = :deleted_count,
    error_message = :error_message, started_at = :started_at,
    finished_at = :finished_at, updated_at = NOW()
WHERE id = :id RETURNING *;

DELETE FROM kh_evaluation_dataset_sync WHERE id = :id RETURNING *;
```

#### `kh_evaluation_run`：评估运行记录

```sql
INSERT INTO kh_evaluation_run
  (id, experiment_id, source_revision, status, release_name,
   judge_model, threshold_snapshot, summary_scores, gate_failures)
VALUES
  (:id, :experiment_id, :source_revision, 'queued', :release_name,
   :judge_model, CAST(:threshold_snapshot AS jsonb), '{}'::jsonb, '[]'::jsonb)
RETURNING *;

SELECT * FROM kh_evaluation_run
WHERE experiment_id = :experiment_id
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_evaluation_run
SET status = :status, summary_scores = CAST(:summary_scores AS jsonb),
    gate_failures = CAST(:gate_failures AS jsonb), error_message = :error_message,
    started_at = :started_at, finished_at = :finished_at, updated_at = NOW()
WHERE id = :id RETURNING *;

DELETE FROM kh_evaluation_run WHERE id = :id RETURNING *;
```

#### `kh_evaluation_run_item`：单用例运行结果

```sql
INSERT INTO kh_evaluation_run_item
  (id, run_id, case_id, case_snapshot, actual_output, scores,
   langfuse_trace_id, langfuse_trace_url, status, error_message)
VALUES
  (:id, :run_id, :case_id, CAST(:case_snapshot AS jsonb), CAST(:actual_output AS jsonb),
   CAST(:scores AS jsonb), :langfuse_trace_id, :langfuse_trace_url, :status, :error_message)
RETURNING *;

SELECT * FROM kh_evaluation_run_item
WHERE run_id = :run_id
ORDER BY created_at ASC LIMIT :limit OFFSET :offset;

UPDATE kh_evaluation_run_item
SET actual_output = CAST(:actual_output AS jsonb), scores = CAST(:scores AS jsonb),
    status = :status, error_message = :error_message
WHERE id = :id RETURNING *;

DELETE FROM kh_evaluation_run_item WHERE id = :id RETURNING *;
```

### 3.6 Agent 安全审计

#### `kh_agent_audit_log`：Agent 调用与安全事件

```sql
INSERT INTO kh_agent_audit_log
  (id, user_id, session_id, request_type, status, risk_level, risk_signals,
   query_hash, query_preview, knowledge_scope, retrieval_plan,
   retrieval_count, tool_call_count, model_name, latency_ms,
   error_code, error_message, metadata)
VALUES
  (:id, :user_id, :session_id, :request_type, :status, :risk_level,
   CAST(:risk_signals AS jsonb), :query_hash, :query_preview, :knowledge_scope,
   :retrieval_plan, :retrieval_count, :tool_call_count, :model_name,
   :latency_ms, :error_code, :error_message, CAST(:metadata AS jsonb))
RETURNING *;

SELECT * FROM kh_agent_audit_log
WHERE (:user_id IS NULL OR user_id = :user_id)
  AND (:risk_level IS NULL OR risk_level = :risk_level)
ORDER BY created_at DESC LIMIT :limit OFFSET :offset;

UPDATE kh_agent_audit_log
SET status = :status, latency_ms = :latency_ms,
    error_code = :error_code, error_message = :error_message,
    metadata = metadata || CAST(:metadata_patch AS jsonb), updated_at = NOW()
WHERE id = :id RETURNING *;

DELETE FROM kh_agent_audit_log
WHERE created_at < :retention_before RETURNING id;
```

### 3.7 评估实验安全删除顺序

```sql
BEGIN;

DELETE FROM kh_evaluation_run_item
WHERE run_id IN (SELECT id FROM kh_evaluation_run WHERE experiment_id = :experiment_id);
DELETE FROM kh_evaluation_run WHERE experiment_id = :experiment_id;
DELETE FROM kh_evaluation_dataset_sync WHERE experiment_id = :experiment_id;
DELETE FROM kh_evaluation_case WHERE experiment_id = :experiment_id;
DELETE FROM kh_evaluation_experiment WHERE id = :experiment_id;

COMMIT;
```

---

## 4. Elasticsearch CRUD

### 4.1 索引清单

| 索引 | 粒度 | 主要用途 | 主键 `_id` |
| --- | --- | --- | --- |
| `kh_document` | 一篇文档一条 | 文档级全文检索 | `documentId` |
| `kh_chunk` | 一个子块一条 | BM25、IK 中文检索、1024 维向量 kNN | `chunkId` |
| `kh_parent_chunk` | 一个父块一条 | 子块命中后的父上下文回填 | `parentChunkId` |

### 4.2 `kh_document`

```http
# 新增/覆盖
PUT /kh_document/_doc/10001?refresh=true
{
  "id": "10001",
  "title": "员工考勤制度",
  "summary": "考勤、迟到和补卡规则",
  "content": "文档解析后的完整正文",
  "tags": ["制度", "考勤"],
  "status": 1,
  "contentVersion": 1,
  "buildId": "8c8a2dd5-18c2-4b84-aede-14cb8f7c3260",
  "buildFingerprint": "sha256-value",
  "parseProvider": "builtin",
  "categoryId": "10",
  "authorId": "user-1",
  "teamId": null,
  "isPublic": false,
  "visibility": "private",
  "allowedRoleCodes": [],
  "allowedUserIds": [],
  "allowedTeamIds": [],
  "permissionVersion": 1,
  "publishTime": "2026-09-11T08:00:00.000Z"
}

# 查主键
GET /kh_document/_doc/10001

# 查列表；生产检索必须保留 status 和权限过滤。
POST /kh_document/_search
{
  "from": 0,
  "size": 20,
  "query": {
    "bool": {
      "must": [{ "multi_match": { "query": "考勤补卡", "fields": ["title^3", "summary^2", "content"] } }],
      "filter": [{ "term": { "status": 1 } }],
      "should": [
        { "term": { "visibility": "public" } },
        { "term": { "authorId": "user-1" } },
        { "term": { "allowedUserIds": "user-1" } }
      ],
      "minimum_should_match": 1
    }
  },
  "sort": [{ "_score": "desc" }, { "publishTime": "desc" }]
}

# 改部分字段
POST /kh_document/_update/10001?refresh=true
{
  "doc": {
    "title": "员工考勤管理制度",
    "isPublic": true,
    "visibility": "public",
    "permissionVersion": 2
  }
}

# 删
DELETE /kh_document/_doc/10001?refresh=true
```

### 4.3 `kh_chunk`

```http
# 新增/覆盖。embedding 必须由项目 Embedding 模型生成，且当前维度为 1024。
PUT /kh_chunk/_doc/10001-child-0?refresh=true
{
  "chunk_id": "10001-child-0",
  "document_id": "10001",
  "document_title": "员工考勤制度",
  "document_title_ik": "员工考勤制度",
  "content": "迟到超过 30 分钟需要提交补卡说明。",
  "content_ik": "迟到超过 30 分钟需要提交补卡说明。",
  "heading": "迟到处理",
  "heading_ik": "迟到处理",
  "heading_path": "考勤管理 / 迟到处理",
  "heading_path_ik": "考勤管理 / 迟到处理",
  "content_hash": "sha256-value",
  "content_version": 1,
  "build_id": "8c8a2dd5-18c2-4b84-aede-14cb8f7c3260",
  "build_fingerprint": "build-sha256-value",
  "token_count": 18,
  "block_type": "text",
  "chunk_index": 0,
  "total_chunks": 12,
  "author_id": "user-1",
  "doc_status": 1,
  "is_public": false,
  "visibility": "private",
  "allowed_role_codes": [],
  "allowed_user_ids": [],
  "allowed_team_ids": [],
  "permission_version": 1,
  "chunk_level": "child",
  "parent_chunk_id": "10001-parent-0",
  "parent_index": 0,
  "child_index": 0,
  "publish_time": "2026-09-11T08:00:00.000Z",
  "indexed_at": "2026-09-11T08:01:00.000Z"
}

# 写入向量时，把 VECTOR_1024_FLOATS 替换为合法的 1024 个浮点数数组。
POST /kh_chunk/_update/10001-child-0?refresh=true
{
  "doc": { "embedding": VECTOR_1024_FLOATS }
}

# 查主键
GET /kh_chunk/_doc/10001-child-0

# BM25 + 权限过滤
POST /kh_chunk/_search
{
  "size": 20,
  "query": {
    "bool": {
      "must": [{ "multi_match": { "query": "迟到补卡", "fields": ["document_title_ik^3", "heading_path_ik^2", "content_ik"] } }],
      "filter": [{ "term": { "doc_status": 1 } }],
      "should": [
        { "term": { "visibility": "public" } },
        { "term": { "author_id": "user-1" } },
        { "term": { "allowed_user_ids": "user-1" } }
      ],
      "minimum_should_match": 1
    }
  }
}

# 改权限字段
POST /kh_chunk/_update/10001-child-0?refresh=true
{
  "doc": {
    "is_public": true,
    "visibility": "public",
    "permission_version": 2
  }
}

# 删单块
DELETE /kh_chunk/_doc/10001-child-0?refresh=true

# 按文档批量删除全部子块
POST /kh_chunk/_delete_by_query?refresh=true
{
  "query": { "term": { "document_id": "10001" } }
}
```

向量查询示例中的 `query_vector` 同样必须替换为 1024 维数组：

```http
POST /kh_chunk/_search
{
  "size": 8,
  "knn": {
    "field": "embedding",
    "query_vector": VECTOR_1024_FLOATS,
    "k": 40,
    "num_candidates": 320,
    "filter": {
      "bool": {
        "filter": [{ "term": { "doc_status": 1 } }],
        "should": [
          { "term": { "visibility": "public" } },
          { "term": { "author_id": "user-1" } },
          { "term": { "allowed_user_ids": "user-1" } }
        ],
        "minimum_should_match": 1
      }
    }
  }
}
```

### 4.4 `kh_parent_chunk`

```http
# 新增/覆盖；父块不保存 embedding。
PUT /kh_parent_chunk/_doc/10001-parent-0?refresh=true
{
  "chunk_id": "10001-parent-0",
  "document_id": "10001",
  "document_title": "员工考勤制度",
  "content": "包含完整语义上下文的父块正文",
  "content_ik": "包含完整语义上下文的父块正文",
  "heading": "迟到处理",
  "heading_path": "考勤管理 / 迟到处理",
  "content_hash": "sha256-value",
  "content_version": 1,
  "build_id": "8c8a2dd5-18c2-4b84-aede-14cb8f7c3260",
  "build_fingerprint": "build-sha256-value",
  "token_count": 380,
  "block_type": "text",
  "author_id": "user-1",
  "doc_status": 1,
  "is_public": false,
  "visibility": "private",
  "allowed_role_codes": [],
  "allowed_user_ids": [],
  "allowed_team_ids": [],
  "permission_version": 1,
  "parent_index": 0,
  "total_chunks": 12,
  "indexed_at": "2026-09-11T08:01:00.000Z"
}

GET /kh_parent_chunk/_doc/10001-parent-0

POST /kh_parent_chunk/_search
{
  "size": 20,
  "query": {
    "bool": {
      "filter": [
        { "terms": { "chunk_id": ["10001-parent-0", "10001-parent-1"] } },
        { "term": { "doc_status": 1 } }
      ]
    }
  }
}

POST /kh_parent_chunk/_update/10001-parent-0?refresh=true
{
  "doc": { "content": "更新后的父块正文", "content_version": 2 }
}

DELETE /kh_parent_chunk/_doc/10001-parent-0?refresh=true

POST /kh_parent_chunk/_delete_by_query?refresh=true
{
  "query": { "term": { "document_id": "10001" } }
}
```

### 4.5 ES 一致性修复检查

```http
# 查看某文档在三个索引中的记录数。
POST /kh_document,kh_chunk,kh_parent_chunk/_count
{
  "query": {
    "bool": {
      "should": [
        { "term": { "id": "10001" } },
        { "term": { "document_id": "10001" } }
      ],
      "minimum_should_match": 1
    }
  }
}
```

---

## 5. Neo4j CRUD

### 5.1 节点标签与主键

| 标签 | 唯一键 | 说明 |
| --- | --- | --- |
| `Document` | `id` | 文档图谱根节点与权限快照 |
| `Page` | `id` | 页面 |
| `Block` | `id` | 版面块；可能同时带 `Table`、`Image` 或 `Formula` 标签 |
| `Asset` | `id` | 图片等资源 |
| `Section` | `id` | 标题章节 |
| `Chunk` | `id` | 父/子分块证据 |
| `Entity` | `id` | 单文档实体 |
| `Relation` | `id` | 关系证据节点 |
| `CanonicalEntity` | `key` | 跨文档归一化实体 |
| `CodeRepository` | `id` | 代码图谱根节点 |
| `CodeFile` | `id` | 代码文件 |
| `CodeSymbol` | `id` | 类、方法、函数等代码符号 |
| `EntityAlias` | 当前无约束 | 检索层兼容的可选别名节点，当前同步器不主动创建 |

### 5.2 文档图谱节点

以下语句使用 Neo4j 参数 `$id`、`$props`。`$props` 是属性 Map；应避免在其中放入另一份冲突主键。

```cypher
// Document
MERGE (n:Document {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Document {id: $id}) RETURN n;
MATCH (n:Document {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Document {id: $id}) DETACH DELETE n;

// Page
MERGE (n:Page {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Page {id: $id}) RETURN n;
MATCH (n:Page {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Page {id: $id}) DETACH DELETE n;

// Block
MERGE (n:Block {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Block {id: $id}) RETURN n;
MATCH (n:Block {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Block {id: $id}) DETACH DELETE n;

// Asset
MERGE (n:Asset {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Asset {id: $id}) RETURN n;
MATCH (n:Asset {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Asset {id: $id}) DETACH DELETE n;

// Section
MERGE (n:Section {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Section {id: $id}) RETURN n;
MATCH (n:Section {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Section {id: $id}) DETACH DELETE n;

// Chunk
MERGE (n:Chunk {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Chunk {id: $id}) RETURN n;
MATCH (n:Chunk {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Chunk {id: $id}) DETACH DELETE n;

// Entity
MERGE (n:Entity {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Entity {id: $id}) RETURN n;
MATCH (n:Entity {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Entity {id: $id}) DETACH DELETE n;

// Relation 证据节点
MERGE (n:Relation {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:Relation {id: $id}) RETURN n;
MATCH (n:Relation {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:Relation {id: $id}) DETACH DELETE n;

// CanonicalEntity 使用 key 而不是 id
MERGE (n:CanonicalEntity {key: $key}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:CanonicalEntity {key: $key}) RETURN n;
MATCH (n:CanonicalEntity {key: $key}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:CanonicalEntity {key: $key}) DETACH DELETE n;
```

Block 的版面子类型通过附加标签维护：

```cypher
MATCH (b:Block {id: $id}) SET b:Table RETURN b;
MATCH (b:Block {id: $id}) SET b:Image RETURN b;
MATCH (b:Block {id: $id}) SET b:Formula RETURN b;
MATCH (b:Block {id: $id}) REMOVE b:Table, b:Image, b:Formula RETURN b;
```

### 5.3 代码图谱节点

```cypher
// CodeRepository
MERGE (n:CodeRepository {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeRepository {id: $id}) RETURN n;
MATCH (n:CodeRepository {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeRepository {id: $id}) DETACH DELETE n;

// CodeFile
MERGE (n:CodeFile {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeFile {id: $id}) RETURN n;
MATCH (n:CodeFile {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeFile {id: $id}) DETACH DELETE n;

// CodeSymbol
MERGE (n:CodeSymbol {id: $id}) SET n += $props, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeSymbol {id: $id}) RETURN n;
MATCH (n:CodeSymbol {id: $id}) SET n += $patch, n.updatedAt = datetime() RETURN n;
MATCH (n:CodeSymbol {id: $id}) DETACH DELETE n;

// 可选 EntityAlias
MERGE (n:EntityAlias {id: $id}) SET n.name = $name, n.updatedAt = datetime() RETURN n;
MATCH (n:EntityAlias {id: $id}) RETURN n;
MATCH (n:EntityAlias {id: $id}) SET n.name = $name, n.updatedAt = datetime() RETURN n;
MATCH (n:EntityAlias {id: $id}) DETACH DELETE n;
```

### 5.4 关系 CRUD

#### 文档结构关系

```cypher
// Document-HAS_PAGE->Page
MATCH (a:Document {id: $documentId}), (b:Page {id: $pageId}) MERGE (a)-[r:HAS_PAGE]->(b) RETURN r;
MATCH (a:Document {id: $documentId})-[r:HAS_PAGE]->(b:Page) RETURN r, b ORDER BY b.pageIndex;
MATCH (:Document {id: $documentId})-[r:HAS_PAGE]->(:Page {id: $pageId}) SET r += $patch RETURN r;
MATCH (:Document {id: $documentId})-[r:HAS_PAGE]->(:Page {id: $pageId}) DELETE r;

// Document/Page-HAS_BLOCK->Block
MATCH (a:Document {id: $documentId}), (b:Block {id: $blockId}) MERGE (a)-[r:HAS_BLOCK]->(b) RETURN r;
MATCH (a)-[r:HAS_BLOCK]->(b:Block {id: $blockId}) RETURN labels(a), a, r, b;
MATCH (a)-[r:HAS_BLOCK]->(b:Block {id: $blockId}) SET r += $patch RETURN r;
MATCH (a)-[r:HAS_BLOCK]->(b:Block {id: $blockId}) DELETE r;

// Document/Page-HAS_ASSET->Asset
MATCH (a:Document {id: $documentId}), (b:Asset {id: $assetId}) MERGE (a)-[r:HAS_ASSET]->(b) RETURN r;
MATCH (a)-[r:HAS_ASSET]->(b:Asset {id: $assetId}) RETURN labels(a), a, r, b;
MATCH (a)-[r:HAS_ASSET]->(b:Asset {id: $assetId}) SET r += $patch RETURN r;
MATCH (a)-[r:HAS_ASSET]->(b:Asset {id: $assetId}) DELETE r;

// Block-USES_ASSET->Asset
MATCH (a:Block {id: $blockId}), (b:Asset {id: $assetId}) MERGE (a)-[r:USES_ASSET]->(b) RETURN r;
MATCH (a:Block {id: $blockId})-[r:USES_ASSET]->(b:Asset) RETURN r, b;
MATCH (:Block {id: $blockId})-[r:USES_ASSET]->(:Asset {id: $assetId}) SET r += $patch RETURN r;
MATCH (:Block {id: $blockId})-[r:USES_ASSET]->(:Asset {id: $assetId}) DELETE r;

// Document-HAS_SECTION->Section
MATCH (a:Document {id: $documentId}), (b:Section {id: $sectionId}) MERGE (a)-[r:HAS_SECTION]->(b) RETURN r;
MATCH (a:Document {id: $documentId})-[r:HAS_SECTION]->(b:Section) RETURN r, b;
MATCH (:Document {id: $documentId})-[r:HAS_SECTION]->(:Section {id: $sectionId}) SET r += $patch RETURN r;
MATCH (:Document {id: $documentId})-[r:HAS_SECTION]->(:Section {id: $sectionId}) DELETE r;

// Section/Page/Block-HAS_CHUNK->Chunk
MATCH (a:Section {id: $sectionId}), (b:Chunk {id: $chunkId}) MERGE (a)-[r:HAS_CHUNK]->(b) RETURN r;
MATCH (a)-[r:HAS_CHUNK]->(b:Chunk {id: $chunkId}) RETURN labels(a), a, r, b;
MATCH (a)-[r:HAS_CHUNK]->(b:Chunk {id: $chunkId}) SET r += $patch RETURN r;
MATCH (a)-[r:HAS_CHUNK]->(b:Chunk {id: $chunkId}) DELETE r;
```

#### 实体与关系证据

```cypher
// Entity-CANONICAL->CanonicalEntity
MATCH (a:Entity {id: $entityId}), (b:CanonicalEntity {key: $canonicalKey}) MERGE (a)-[r:CANONICAL]->(b) RETURN r;
MATCH (a:Entity {id: $entityId})-[r:CANONICAL]->(b:CanonicalEntity) RETURN r, b;
MATCH (:Entity {id: $entityId})-[r:CANONICAL]->(:CanonicalEntity {key: $canonicalKey}) SET r += $patch RETURN r;
MATCH (:Entity {id: $entityId})-[r:CANONICAL]->(:CanonicalEntity {key: $canonicalKey}) DELETE r;

// Entity-MENTIONED_IN->Block/Chunk
MATCH (a:Entity {id: $entityId}), (b:Chunk {id: $chunkId}) MERGE (a)-[r:MENTIONED_IN]->(b) RETURN r;
MATCH (a:Entity {id: $entityId})-[r:MENTIONED_IN]->(b) RETURN r, labels(b), b;
MATCH (:Entity {id: $entityId})-[r:MENTIONED_IN]->(b {id: $evidenceId}) SET r += $patch RETURN r;
MATCH (:Entity {id: $entityId})-[r:MENTIONED_IN]->(b {id: $evidenceId}) DELETE r;

// Entity-RELATES->Entity；type 属性是业务关系类型。
MATCH (a:Entity {id: $fromId}), (b:Entity {id: $toId})
MERGE (a)-[r:RELATES {type: $relationType}]->(b) SET r += $props RETURN r;
MATCH (a:Entity {id: $fromId})-[r:RELATES]->(b:Entity) RETURN a, r, b;
MATCH (:Entity {id: $fromId})-[r:RELATES {type: $oldType}]->(:Entity {id: $toId}) SET r.type = $newType RETURN r;
MATCH (:Entity {id: $fromId})-[r:RELATES]->(:Entity {id: $toId}) DELETE r;

// Entity-HAS_RELATION->Relation
MATCH (a:Entity {id: $entityId}), (b:Relation {id: $relationId}) MERGE (a)-[r:HAS_RELATION]->(b) RETURN r;
MATCH (a:Entity {id: $entityId})-[r:HAS_RELATION]->(b:Relation) RETURN r, b;
MATCH (:Entity {id: $entityId})-[r:HAS_RELATION]->(:Relation {id: $relationId}) SET r += $patch RETURN r;
MATCH (:Entity {id: $entityId})-[r:HAS_RELATION]->(:Relation {id: $relationId}) DELETE r;

// Relation-TO->Entity
MATCH (a:Relation {id: $relationId}), (b:Entity {id: $entityId}) MERGE (a)-[r:TO]->(b) RETURN r;
MATCH (a:Relation {id: $relationId})-[r:TO]->(b:Entity) RETURN r, b;
MATCH (:Relation {id: $relationId})-[r:TO]->(:Entity {id: $entityId}) SET r += $patch RETURN r;
MATCH (:Relation {id: $relationId})-[r:TO]->(:Entity {id: $entityId}) DELETE r;

// Relation-EVIDENCED_BY->Block/Chunk
MATCH (a:Relation {id: $relationId}), (b:Chunk {id: $chunkId}) MERGE (a)-[r:EVIDENCED_BY]->(b) RETURN r;
MATCH (a:Relation {id: $relationId})-[r:EVIDENCED_BY]->(b) RETURN r, labels(b), b;
MATCH (:Relation {id: $relationId})-[r:EVIDENCED_BY]->(b {id: $evidenceId}) SET r += $patch RETURN r;
MATCH (:Relation {id: $relationId})-[r:EVIDENCED_BY]->(b {id: $evidenceId}) DELETE r;

// 可选别名关系
MATCH (a:Entity {id: $entityId}), (b:EntityAlias {id: $aliasId}) MERGE (a)-[r:HAS_ALIAS]->(b) RETURN r;
MATCH (a:Entity {id: $entityId})-[r:HAS_ALIAS]->(b:EntityAlias) RETURN r, b;
MATCH (:Entity {id: $entityId})-[r:HAS_ALIAS]->(:EntityAlias {id: $aliasId}) SET r += $patch RETURN r;
MATCH (:Entity {id: $entityId})-[r:HAS_ALIAS]->(:EntityAlias {id: $aliasId}) DELETE r;
```

#### 代码结构关系

```cypher
// CodeRepository-CONTAINS_FILE->CodeFile
MATCH (a:CodeRepository {id: $repositoryId}), (b:CodeFile {id: $fileId}) MERGE (a)-[r:CONTAINS_FILE]->(b) RETURN r;
MATCH (a:CodeRepository {id: $repositoryId})-[r:CONTAINS_FILE]->(b:CodeFile) RETURN r, b ORDER BY b.relativePath;
MATCH (:CodeRepository {id: $repositoryId})-[r:CONTAINS_FILE]->(:CodeFile {id: $fileId}) SET r += $patch RETURN r;
MATCH (:CodeRepository {id: $repositoryId})-[r:CONTAINS_FILE]->(:CodeFile {id: $fileId}) DELETE r;

// CodeFile-DECLARES->CodeSymbol
MATCH (a:CodeFile {id: $fileId}), (b:CodeSymbol {id: $symbolId}) MERGE (a)-[r:DECLARES]->(b) RETURN r;
MATCH (a:CodeFile {id: $fileId})-[r:DECLARES]->(b:CodeSymbol) RETURN r, b ORDER BY b.startLine;
MATCH (:CodeFile {id: $fileId})-[r:DECLARES]->(:CodeSymbol {id: $symbolId}) SET r += $patch RETURN r;
MATCH (:CodeFile {id: $fileId})-[r:DECLARES]->(:CodeSymbol {id: $symbolId}) DELETE r;

// CodeSymbol-CALLS->CodeSymbol；关系 id 来自 PostgreSQL kh_code_relation.id。
MATCH (a:CodeSymbol {id: $fromId}), (b:CodeSymbol {id: $toId})
MERGE (a)-[r:CALLS {id: $relationId}]->(b)
SET r.repositoryId = $repositoryId, r.confidence = $confidence, r.relationType = $relationType
RETURN r;
MATCH (a:CodeSymbol {id: $fromId})-[r:CALLS]->(b:CodeSymbol) RETURN a, r, b;
MATCH ()-[r:CALLS {id: $relationId}]->() SET r.confidence = $confidence, r.relationType = $relationType RETURN r;
MATCH ()-[r:CALLS {id: $relationId}]->() DELETE r;
```

### 5.5 按业务聚合删除

```cypher
// 删除一个文档本次构建产生的全部图谱节点；Document 节点也一并删除。
MATCH (n)
WHERE (n:Document AND n.id = $documentId)
   OR n.documentId = $documentId
DETACH DELETE n;

// 删除代码仓库及其文件、符号和 CALLS 关系。
MATCH (n)
WHERE (n:CodeRepository AND n.id = $repositoryId)
   OR n.repositoryId = $repositoryId
DETACH DELETE n;

// 仅删除没有任何 Entity 指向的孤立归一实体。
MATCH (n:CanonicalEntity)
WHERE NOT (:Entity)-[:CANONICAL]->(n)
DETACH DELETE n;
```

### 5.6 图谱查询示例

```cypher
// 查询指定文档的实体、关系和证据。
MATCH (d:Document {id: $documentId})
OPTIONAL MATCH (e1:Entity {documentId: $documentId})-[rel:RELATES]->(e2:Entity)
OPTIONAL MATCH (e1)-[:HAS_RELATION]->(r:Relation)-[:EVIDENCED_BY]->(evidence)
RETURN d, e1, rel, e2, r, evidence
LIMIT 500;

// 查询一个代码符号的一跳调用图。
MATCH (center:CodeSymbol {id: $symbolId})
OPTIONAL MATCH (center)-[out:CALLS]->(callee:CodeSymbol)
OPTIONAL MATCH (caller:CodeSymbol)-[incoming:CALLS]->(center)
RETURN center, out, callee, caller, incoming
LIMIT 200;
```

---

## 6. 跨存储一致性操作

### 6.1 文档发布或重建

1. PostgreSQL 更新 `kh_document` 和 `kh_document_build_status`。
2. MongoDB 读取正文并重新分块。
3. Elasticsearch 先按 `document_id` 删除 `kh_chunk`、`kh_parent_chunk` 旧数据，再写入新构建版本，同时覆盖 `kh_document`。
4. Neo4j 按 `documentId` 删除旧图谱，再写入新 Document/Chunk/Entity/Relation 图。
5. 所有目标成功后，把构建状态标记为 `success`；任一路失败记录错误并由消息补偿机制重试。

### 6.2 文档删除

```text
PostgreSQL kh_document 软删除
        ↓
Elasticsearch 删除 kh_document/_doc/{id}
        ↓
Elasticsearch 对 kh_chunk、kh_parent_chunk 执行 document_id delete_by_query
        ↓
Neo4j 删除 Document 及 documentId 相同的全部节点
        ↓
按产品策略清理 MongoDB 正文和对象存储原文件
```

不建议在生产环境手工执行上述多步操作。优先调用项目的文档删除服务，以便复用事务、MQ 补偿、构建状态和审计日志。

## 7. 快速核查命令

```sql
-- PostgreSQL：列出项目表。
SELECT table_name
FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'kh_%'
ORDER BY table_name;
```

```http
# Elasticsearch：列出项目索引。
GET /_cat/indices/kh_*?v&s=index
```

```cypher
// Neo4j：节点标签、关系类型和数量。
MATCH (n) UNWIND labels(n) AS label RETURN label, count(*) AS count ORDER BY label;
MATCH ()-[r]->() RETURN type(r) AS relationshipType, count(*) AS count ORDER BY relationshipType;
```

## 8. 项目实现定位

- PostgreSQL 表结构与演进：`src/migrations/`
- Elasticsearch 文档索引：`src/pipeline/search-index.service.ts`
- Elasticsearch 父子分块与向量索引：`src/pipeline/vector-index.service.ts`
- Neo4j 文档图谱同步：`src/graph/graph-sync.service.ts`
- Neo4j 代码图谱同步：`src/graph/code-graph-sync.service.ts`
- Neo4j 连接、约束与通用执行入口：`src/graph/neo4j.service.ts`

本文是运维、排障和开发联调参考。生产业务写入仍应优先走对应 Service/API，以确保权限校验、事务、审计日志和跨存储补偿逻辑同时生效。

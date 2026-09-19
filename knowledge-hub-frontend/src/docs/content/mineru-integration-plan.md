# MinerU 接入规划与当前落地

## 目标 {#goal}

MinerU 在本项目中定位为“文档理解增强层”，放在上传解析链路前半段：

```text
上传文件
  -> FileParserService
  -> MinerU 优先解析复杂文档
  -> 失败降级内置 parser
  -> Markdown + 结构化 JSON 写入 Mongo
  -> 发布后 MQ 触发 RAG 重建
  -> 分块 / embedding / ES kh_chunk
```

当前版本对 `pdf / docx / pptx / xlsx` 优先使用 MinerU。
`txt / md` 仍然直接按 UTF-8 读取，因为它们已经是纯文本/Markdown，不需要 OCR 或版面理解。
MinerU 统一通过项目根目录 `docker-compose.yml` 引入的 `mineru` 服务接入，后端通过 `MINERU_API_URL` 调用 MinerU API。

## 环境变量 {#environment}

```bash
MINERU_ENABLED=true
MINERU_API_URL=http://localhost:8000
MINERU_CONTAINER_API_URL=http://mineru:8000
MINERU_EXTENSIONS=pdf,docx,pptx,xlsx
MINERU_TIMEOUT_MS=180000
```

可选参数：

```bash
MINERU_BACKEND=pipeline
MINERU_METHOD=auto
MINERU_LANG=ch
```

说明：

- 默认 `MINERU_ENABLED=false`，没有启动 Docker MinerU 服务的环境不受影响。
- 本机运行后端、Docker 运行 MinerU 时，`MINERU_API_URL` 使用 `http://localhost:8000`。
- Compose 启动的后端使用 `MINERU_CONTAINER_API_URL=http://mineru:8000`，不会改写宿主机使用的 `MINERU_API_URL`。

## 兜底逻辑 {#fallback}

```mermaid
flowchart TD
    A["调用详细文件解析服务（FileParserService.parseDetailed）"] --> B{"文件扩展名是否支持？"}
    B -- "否" --> C["返回请求参数错误（BadRequestException）"]
    B -- "是" --> D{"MinerU 是否开启且支持该扩展名"}
    D -- "否" --> H["使用内置解析器"]
    D -- "是" --> E["调用 MinerU 服务解析文件<br/>（Docker mineru-api /file_parse）"]
    E --> F{"MinerU 是否成功并输出 Markdown？"}
    F -- "是" --> G["返回 MinerU 解析结果<br/>Markdown、块、资源和元数据"]
    F -- "否" --> I["记录警告并准备降级原因"]
    I --> H
    H --> J["返回内置解析结果<br/>Markdown 和元数据"]

    %% @link A #/docs/mineru-integration-plan?section=input-validation "查看 parseDetailed 输入"
    %% @link B #/docs/mineru-integration-plan?section=input-validation "查看扩展名校验"
    %% @link C #/docs/mineru-integration-plan?section=input-validation "查看不支持格式的异常"
    %% @link D #/docs/mineru-integration-plan?section=provider-routing "查看解析提供方路由条件"
    %% @link E #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU API 调用"
    %% @link F #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU 成功判定"
    %% @link G #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU 结构化结果"
    %% @link H #/docs/mineru-integration-plan?section=builtin-fallback "查看内置解析器降级"
    %% @link I #/docs/mineru-integration-plan?section=builtin-fallback "查看降级原因记录"
    %% @link J #/docs/mineru-integration-plan?section=builtin-fallback "查看内置解析结果"
```

### 输入和扩展名校验 {#input-validation}

`FileParserService.parseDetailed(file)` 是统一入口。它先读取扩展名并检查是否属于项目支持范围；不支持时直接抛出 `BadRequestException`，不会调用 MinerU 或内置 parser。

### 解析提供方路由 {#provider-routing}

只有 `MINERU_ENABLED=true`、扩展名位于 `MINERU_EXTENSIONS` 且 MinerU 客户端可用时才进入 MinerU 主路径。否则直接使用内置 parser；因此“未启用 MinerU”是正常配置分支，不算异常。

### MinerU 主路径 {#mineru-primary}

后端向 `/file_parse` 提交文件。只有请求成功且返回非空 Markdown 才认定解析成功，同时保留 `blocks`、`assets` 和 `meta`，并把 `provider` 标记为 `mineru`。

### 内置解析器降级 {#builtin-fallback}

MinerU 超时、服务不可用、返回异常或 Markdown 为空时，系统记录 warning 与 `fallback reason`，随后调用相同格式的内置 parser。上传接口仍可成功，但 `provider` 会是 `builtin`，便于排查实际使用的解析路径。

关键点：

- MinerU 失败不会中断上传解析，`pdf / docx / pptx / xlsx` 会自动回到当前内置 parser。
- 上传接口返回 `parseProvider` 和 `parseStats`，方便人工确认是否走 MinerU。
- Mongo `document_content` 保存 `parseProvider / parseMeta / parseBlocks / parseAssets`。
- RAG 分块后的 `kh_chunk` 会写入 `parser_provider / parser_meta`。

## 手动验证 {#manual-verification}

启动 MinerU：

以下 Compose 命令均在项目根目录执行：

```bash
docker compose --profile mineru up -d mineru
```

确认健康状态：

```bash
docker compose --profile mineru ps mineru
```

启动后端：

```bash
MINERU_ENABLED=true MINERU_API_URL=http://localhost:8000 pnpm run start:dev
```

如果后端也由根 Compose 启动，容器内地址由根 `.env` 的以下变量提供：

```bash
MINERU_CONTAINER_API_URL=http://mineru:8000
```

上传 PDF：

```bash
curl -v --max-time 120 -X POST http://localhost:3000/documents/upload/parse \
  -F 'file=@./test-files/李先生_28岁_76761.pdf'
```

上传 DOCX / PPTX / XLSX：

```bash
curl -v --max-time 120 -X POST http://localhost:3000/documents/upload/parse \
  -F 'file=@./test-files/宠物大类页改版.docx'

curl -v --max-time 120 -X POST http://localhost:3000/documents/upload/parse \
  -F 'file=@./test-files/申论总结课.pptx'

curl -v --max-time 120 -X POST http://localhost:3000/documents/upload/parse \
  -F 'file=@./test-files/员工考勤表.xlsx'
```

期望返回中可以看到：

```json
{
  "parseProvider": "mineru",
  "parseStats": {
    "text": 10,
    "table": 1
  }
}
```

如果 Docker MinerU 服务未启动、超时、输出为空或执行失败，期望看到：

```json
{
  "parseProvider": "builtin"
}
```

同时服务日志会有：

```text
MinerU 解析失败，降级内置 parser
```

## 后续扩展 {#future-work}

已完成：

1. 将 `parseBlocks` 与 chunk offset 对齐，补充 `pageNumber / pageIndex / bbox / layoutType / textLevel` 到每个 chunk。
2. ES `kh_chunk` 写入 `page_number / page_index / bbox / layout_type / text_level`。
3. Neo4j `Chunk` 节点写入 `pageNumber / pageIndex / bbox / layoutType / textLevel`。
4. 分块阶段已保护 MinerU 产生的 HTML `<table>...</table>`，避免表格与前后正文混块。
5. Neo4j 已新增 `Page / Block` 结构节点，`table / image / formula` block 会额外打 `Table / Image / Formula` 标签。

待继续：

1. 对 `table / formula / caption / image` 类型 chunk 做检索加权。
2. 将 `parseBlocks` 输入知识图谱抽取流程，优先从表格、标题层级、公式和图注抽取实体关系。
3. 接入实体关系抽取后，将 `Entity / Relation` 与 `Block / Chunk` 回连。

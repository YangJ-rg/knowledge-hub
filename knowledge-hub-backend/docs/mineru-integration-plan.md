# MinerU 接入规划与当前落地

## 目标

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

当前版本仅支持 MinerU 4.x API，对 `pdf / docx / pptx / xlsx` 优先使用 MinerU。
`txt / md` 仍然直接按 UTF-8 读取，因为它们已经是纯文本/Markdown，不需要 OCR 或版面理解。
MinerU 统一通过项目根目录 `docker-compose.yml` 引入的 `mineru` 服务接入，后端通过 `MINERU_API_URL` 调用 MinerU API。

## 环境变量

```bash
MINERU_ENABLED=true
MINERU_API_URL=http://localhost:8000
MINERU_CONTAINER_API_URL=http://mineru:8000
MINERU_EXTENSIONS=pdf,docx,pptx,xlsx
MINERU_TIMEOUT_MS=180000
```

可选参数：

```bash
MINERU_METHOD=auto # auto 或 ocr，对应 4.x ocr_mode
```

说明：

- 默认 `MINERU_ENABLED=false`，没有启动 Docker MinerU 服务的环境不受影响。
- 本机运行后端、Docker 运行 MinerU 时，`MINERU_API_URL` 使用 `http://localhost:8000`。
- Compose 启动的后端使用 `MINERU_CONTAINER_API_URL=http://mineru:8000`，不会改写宿主机使用的 `MINERU_API_URL`。

## 兜底逻辑

```mermaid
flowchart TD
    A["FileParserService.parseDetailed(file)"] --> B{"扩展名是否支持"}
    B -- "否" --> C["抛 BadRequestException"]
    B -- "是" --> D{"MinerU 是否开启且支持该扩展名"}
    D -- "否" --> H["内置 parser"]
    D -- "是" --> E["调用 Docker mineru-api<br/>4.x 上传、异步任务及结果下载"]
    E --> F{"MinerU 成功且输出 Markdown"}
    F -- "是" --> G["返回 provider=mineru<br/>markdown + blocks + assets + meta"]
    F -- "否" --> I["记录 warn 和 fallback reason"]
    I --> H
    H --> J["返回 provider=builtin<br/>markdown + meta"]
```

关键点：

- MinerU 失败不会中断上传解析，`pdf / docx / pptx / xlsx` 会自动回到当前内置 parser。
- 上传接口返回 `parseProvider` 和 `parseStats`，方便人工确认是否走 MinerU。
- Mongo `document_content` 保存 `parseProvider / parseMeta / parseBlocks / parseAssets`。
- RAG 分块后的 `kh_chunk` 会写入 `parser_provider / parser_meta`。

## 手动验证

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

## 后续扩展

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

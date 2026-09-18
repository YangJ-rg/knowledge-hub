# `src/document/parser/parsers/` 各格式转 Markdown 说明

这份文档专门解释 `src/document/parser/parsers/` 目录里，不同文件格式是如何被转换成 Markdown 的。重点不是“接口怎么调用”，而是“每一种格式内部到底怎么提取文本、如何保留结构、图片和表格怎么处理、失败时怎么降级”。

## 总览 {#overview}

整个解析链路的入口在 `FileParserService.parse()` / `parseDetailed()`。
当 `MINERU_ENABLED=true` 时，`pdf / docx / pptx / xlsx` 会优先调用 Docker 中的 MinerU API；
如果 MinerU 不可用、超时或输出为空，再根据文件扩展名降级到内置 parser。
最终结果统一成 Markdown 字符串返回，并在详细结果中保留解析来源和结构化元数据。

整体策略可以概括成三层：

1. `txt` / `md` 这种纯文本直接读取。
2. `pdf` / `docx` / `pptx` / `xlsx` 这类复杂格式，优先用 MinerU 保留版面、表格、公式、图片等结构。
3. 遇到图片、表格、损坏文件或库解析失败时，尽量局部降级，不让单个内容块拖垮整份文档。

## 解析总图 {#parser-flow}

```mermaid
flowchart TD
    A["上传文件"] --> B["调用文件解析服务（FileParserService.parse）"]
    B --> C{"扩展名"}
    C -- "txt / md" --> D["直接按 UTF-8 读取"]
    C -- "pdf / docx / pptx / xlsx" --> E{"MinerU 是否开启"}
    E -- "是" --> F["调用 MinerU 服务<br/>解析为 Markdown 和内容列表"]
    F -- "失败" --> G["降级到内置解析器"]
    E -- "否" --> G
    G --> H["按文件类型选择内置解析库<br/>PDF、DOCX、PPTX、XLSX"]

    %% @link A #/docs/upload-parse-flow?section=upload-request-validation "查看上传入口与校验"
    %% @link B #/docs/parser-markdown-conversion?section=overview "查看统一解析入口"
    %% @link C #/docs/parser-markdown-conversion?section=builtin-routing "查看扩展名分流"
    %% @link D #/docs/parser-markdown-conversion?section=plain-text "查看 TXT 与 Markdown 读取"
    %% @link E #/docs/mineru-integration-plan?section=provider-routing "查看 MinerU 启用条件"
    %% @link F #/docs/mineru-integration-plan?section=mineru-primary "查看 MinerU 主解析路径"
    %% @link G #/docs/mineru-integration-plan?section=builtin-fallback "查看内置解析降级条件"
    %% @link H #/docs/parser-markdown-conversion?section=builtin-routing "查看各格式内置解析器"
```

## 内置解析器分流 {#builtin-routing}

进入内置路径后，`FileParserService` 按扩展名选择解析器：PDF 使用 `pdf-parse`，DOCX 使用 `mammoth + turndown`，PPTX 优先读取 OOXML 并以 `officeparser` 降级，XLSX 优先使用 `exceljs` 并以 `officeparser` 降级；TXT 与 MD 则直接读取 UTF-8。下面各章节是这些节点的继续下钻说明。

## TXT / MD {#plain-text}

文件实现：[`src/document/parser/parsers/plain-text.parser.ts`](../src/document/parser/parsers/plain-text.parser.ts)

这是最简单的一类：

- 直接把 `Buffer` 按 `utf8` 转成字符串。
- 不做任何结构化处理。
- 调用方把它当成“已经是 Markdown”或者“纯文本”都可以。

### 特点

- 优点：快，几乎没有损耗。
- 缺点：不会额外补结构，也不会做清洗。

### 适用场景

- `.txt`
- `.md`

## PDF {#pdf}

文件实现：[`src/document/parser/parsers/pdf.parser.ts`](../src/document/parser/parsers/pdf.parser.ts)

PDF 的处理是这套解析里最“尽力而为”的一类，因为它同时涉及文本、分页、图片和表格。

### 1. 文本提取

先用 `pdf-parse` 的 `getText()` 按页取文本：

- 能拿到分页信息时，按页输出。
- 每一页都会先放正文，再放这一页对应的图片。
- 页与页之间用空行分隔，尽量保持阅读节奏。

如果 `getText()` 不能提供分页信息，就退回全文文本 `textResult.text`。

### 2. 图片提取 {#pdf-images}

如果调用方提供了 `uploadImage` 回调，就会进入图片提取逻辑：

- 使用 `getImage()` 提取图片。
- 每张图片会先按阈值过滤小图，避免把图标、噪点之类的内容也当成正文资源。
- 每张图片会通过 `uploadImage(bytes, fileName, contentType)` 上传到对象存储。
- 上传成功后，把返回的 URL 以 Markdown 图片语法写回正文。

#### 图片命名规则

PDF 图片会生成类似下面的文件名：

```text
pdf_img_p{pageNumber}_{index}.{ext}
```

### 3. 图片 MIME 推断

图片上传前会根据字节头简单嗅探 MIME 类型：

- JPEG
- PNG
- WebP

识别失败时默认按 `image/png` 处理，保证上传侧总能拿到可用的 `contentType`。

### 4. 表格提取

PDF 的表格是“尽力补充”：

- 调用 `getTable()` 尝试提取表格。
- 只有当正文里还没有明显的 Markdown 表格结构时，才会把表格附加到文末。
- 表格会被统一成二维数组，再转成 Markdown table。

这样做的目的，是尽量避免正文里已经出现表格时，再重复追加一份。

### 5. 容错策略

PDF 的容错比较强：

- 单张图片上传失败，只跳过该图片，不中断整份文档。
- 整批图片提取失败，会直接降级为纯文本解析。
- 表格提取失败，不影响主结果。
- 最后一定会 `destroy()` parser，释放底层资源。

## DOCX {#docx}

文件实现：[`src/document/parser/parsers/docx.parser.ts`](../src/document/parser/parsers/docx.parser.ts)

DOCX 的策略是先把 Word 文档转成 HTML，再把 HTML 转成 Markdown。

### 1. DOCX -> HTML

用 `mammoth.convertToHtml()` 完成第一步转换。

这里显式配置了 `styleMap`，目的有两个：

- 保留标题层级。
- 同时兼容英文 Word 样式名和中文 Word 样式名。

例如：

- `Heading 1` -> `h1`
- `标题 1` -> `h1`

### 2. 图片处理 {#docx-images}

如果传入 `uploadImage`：

- `mammoth.images.imgElement()` 会接管图片。
- 每张图片会先读取成 `Buffer`。
- 然后调用 `uploadImage()` 上传。
- 上传成功后，返回 `src=url`，让后续 HTML 转 Markdown 时保留图片。

如果图片上传失败：

- 记录 warning 日志。
- 返回空 `src`。
- 最终会被清理掉，不影响整篇文档解析。

如果没有传入 `uploadImage`：

- 会主动把 HTML 里的 `<img>` 节点移除。
- 避免 Markdown 里出现超长 base64 图片。

### 3. HTML -> Markdown

第二步用 `turndown` 完成：

- 标题使用 `atx` 风格，也就是 `# / ## / ###`。
- 代码块使用 fenced 形式。
- 列表使用 `-`。
- 再叠加 GFM 支持，保留表格、删除线、任务列表等扩展语法。

### 4. 后处理

最后会做两层清理：

- `cleanMarkdown()` 统一换行、压缩空白。
- `stripEmptyMarkdownImages()` 去掉图片上传失败后遗留的空图片节点。

## PPTX {#pptx}

文件实现：[`src/document/parser/parsers/pptx.parser.ts`](../src/document/parser/parsers/pptx.parser.ts)

PPTX 有两条路径：

1. 优先走自研 ZIP/XML 解析。
2. 如果解压或提取失败，降级到 `officeparser`。

### 1. 自研 ZIP/XML 路径

这里会直接解压 PPTX，按 `ppt/slides/slideN.xml` 的顺序逐页提取。

每一页的输出结构大致是：

1. `## 幻灯片 N`
2. 表格
3. 标题占位符文本
4. 普通段落正文
5. 图片

### 2. 表格提取

会先从 slide XML 里抓 `a:tbl`：

- 每个表格转成 `string[][]`
- 再交给 `toMarkdownTable()` 输出 Markdown 表格

### 3. 标题和正文

PPTX 的文本提取是按 OOXML 的结构来做的：

- `extractPlaceholderTexts()`：提取 `title` / `ctrTitle` 这类占位符文本。
- `extractParagraphTexts()`：提取普通段落文本。
- `extractRunsText()`：把同一段里多个 text run 拼起来，`<a:br/>` 转换成换行。

正文里已经作为标题出现过的文本，会被跳过，避免重复输出。

### 4. 图片提取 {#pptx-images}

如果传入 `uploadImage`：

- 会读取 slide 对应的 `.rels` 文件。
- 找出 `Type` 是 image 的 relationship。
- 再按 slide 中真实出现顺序去定位图片。
- 图片会从 `ppt/media/*` 读取字节并上传。
- 返回的 URL 会用 Markdown 图片语法插回页面。

图片文件名大致长这样：

```text
pptx_slide_{slideNumber}_img_{index}.{extension}
```

### 5. 降级策略

如果自研 ZIP/XML 路径失败：

- 直接调用 `officeparser`
- 把整个 PPTX 转成 Markdown

这保证了即使某些复杂或异常文件没法被精细拆解，仍然能得到一个可读结果。

## XLSX {#xlsx}

文件实现：[`src/document/parser/parsers/xlsx.parser.ts`](../src/document/parser/parsers/xlsx.parser.ts)

XLSX 主要处理表格，也支持把工作表里的图片一起转成 Markdown。

### 1. 工作簿加载

使用 `exceljs` 读取整个 workbook。

然后遍历每个 sheet：

- 先输出 `## SheetName`
- 再输出表格
- 如果有图片，再把图片链接追加在表格后面

### 2. 单元格值归一化

`cellToString()` 会把 Excel 单元格值统一转成字符串，兼容：

- 字符串
- 数字
- 布尔值
- Date
- 公式
- 超链接
- 富文本

这样能尽量保留表格里的真实可读内容。

### 3. 表格输出

每一行会收集成 `string[]`，然后：

- 按整张表的最大列数补齐空单元格
- 再交给 `toMarkdownTable()`

这样可以保证 Markdown 表格列对齐，不会因为稀疏行而错位。

### 4. 图片提取 {#xlsx-images}

如果传入 `uploadImage`：

- 用 `sheet.getImages()` 拿到工作表里的图片引用。
- 再通过 `workbook.getImage(imageId)` 拿到媒体字节。
- 上传成功后，按顺序追加 Markdown 图片语法。

图片文件名大致长这样：

```text
xlsx_{sheetName}_img_{index}.{extension}
```

### 5. 失败降级

`exceljs` 如果解析失败，`FileParserService` 会降级到 `officeparser`：

- 先把整个 XLSX 转成 AST。
- 再从 AST 输出 Markdown。

这是为了兼容一些损坏文件、非标准文件或 `exceljs` 不支持的结构。

## 纯文本辅助层 {#plain-text-helpers}

文件实现：[`src/document/parser/parsers/plain-text.parser.ts`](../src/document/parser/parsers/plain-text.parser.ts)

虽然它很简单，但在整个链路里很重要，因为：

- `txt` / `md` 不需要结构转换。
- 它保证了纯文本文件的解析成本最低。

## 公共辅助工具 {#shared-tools}

### 图片工具

文件实现：[`src/document/parser/utils/image.util.ts`](../src/document/parser/utils/image.util.ts)

这里定义了：

- `ImageUploader`：图片上传回调类型
- `contentTypeToExtension()`：MIME -> 扩展名
- `extensionToContentType()`：扩展名 -> MIME
- `buildMarkdownImage()`：生成 Markdown 图片语法
- `stripEmptyMarkdownImages()`：清理空图片节点

这些工具的作用，是把“图片上传”和“Markdown 输出”之间的契约统一起来。

### Markdown 工具

文件实现：[`src/document/parser/utils/markdown.util.ts`](../src/document/parser/utils/markdown.util.ts)

这里提供了：

- `cleanMarkdown()`：统一换行、压缩空白
- `escapeTableCell()`：转义表格单元格
- `toMarkdownTable()`：二维数组转 Markdown 表格
- `getExtension()`：取扩展名
- `decodeUploadFilename()`：还原 multipart 文件名乱码
- `titleFromFilename()`：从文件名生成标题

其中最关键的是：

- `cleanMarkdown()` 保证最终输出风格统一。
- `toMarkdownTable()` 保证 PDF / PPTX / XLSX 中提取出来的表格能稳定落成 Markdown。

## 一句话总结

这套 `parsers/` 的核心思路不是“把所有文件硬转成纯文本”，而是：

- 尽量保留原始结构
- 图片能上传就上传
- 表格尽量转成 Markdown 表格
- 复杂格式失败时提供降级路径
- 最后统一做 Markdown 清理和格式收口

如果你后面要继续补文档，建议下一份直接写：

1. `FileParserService.parse()` 的分流流程图
2. `uploadImage` 在 PDF / DOCX / PPTX / XLSX 里的差异
3. `officeparser` 降级路径的适用边界

export type ParserProvider = 'builtin' | 'mineru' | 'image-ocr';

export type ParsedBlockType =
  | 'text'
  | 'header'
  | 'footer'
  | 'title'
  | 'table'
  | 'formula'
  | 'image'
  | 'caption'
  | 'list'
  | 'code'
  | 'unknown';

export interface ParsedBlock {
  /** 归一化后的块类型，用于检索、分块、KG 等内部逻辑。 */
  type: ParsedBlockType;
  /** MinerU 原始 type，例如 text / image / table / header / footer。 */
  layoutType?: string | null;
  content?: string;
  /** 表格 HTML，MinerU table block 的 table_body 原样保留。 */
  tableHtml?: string;
  /** 图片相对路径，通常形如 images/xxx.jpg。 */
  assetPath?: string;
  /** Markdown 标题层级，来自 MinerU text_level。 */
  textLevel?: number | null;
  /** 业务页码，从 MinerU page_idx + 1 得到。 */
  pageNumber?: number | null;
  /** MinerU 原始页索引，从 0 开始。 */
  pageIndex?: number | null;
  /** MinerU bbox，通常为 [x1, y1, x2, y2]。 */
  bbox?: number[] | null;
}

export interface ParsedAsset {
  type: 'image' | 'table' | 'formula' | 'file';
  path?: string;
  url?: string;
  pageNumber?: number | null;
  contentType?: string;
}

/** Exact Markdown offsets for a table generated from a workbook range. */
export interface WorkbookTable {
  sheet: string;
  range: string;
  startOffset: number;
  endOffset: number;
}

export interface ParseResult {
  /** 最终进入 Mongo 正文、后续分块和检索链路的 Markdown。 */
  markdown: string;
  /** 解析来源：当前内置 parser 或 MinerU。 */
  provider: ParserProvider;
  workbookTables?: WorkbookTable[];
  /** 结构化块，主要来自 MinerU content_list.json，后续可用于 KG/页码引用。 */
  blocks?: ParsedBlock[];
  /** 解析过程中产生或上传的图片/表格/公式等资产。 */
  assets?: ParsedAsset[];
  /** 解析耗时、页数、块统计、降级原因等观测信息。 */
  meta?: Record<string, unknown>;
}

export interface ParseInput {
  originalname: string;
  buffer: Buffer;
  size?: number;
}

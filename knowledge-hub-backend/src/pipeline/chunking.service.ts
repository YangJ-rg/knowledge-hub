import { createHash } from 'crypto';
import { isMainThread, Worker } from 'node:worker_threads';
import { join } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import {
  encodingForModel,
  getEncoding,
  type Tiktoken,
  type TiktokenModel,
} from 'js-tiktoken';
import {
  PIPELINE_CONFIG_NAMESPACE,
  type PipelineConfig,
} from '../config/pipeline.config';
import type { ParsedBlock, WorkbookTable } from '../document/parser/types/parse-result';
import { DocumentChunk } from './types/pipeline.types';

type ChunkBlockType = NonNullable<DocumentChunk['blockType']>;
type DraftChunk = Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>;

interface MarkdownBlock {
  type: ChunkBlockType;
  content: string;
  startOffset: number;
  endOffset: number;
}

interface LocatedParseBlock {
  block: ParsedBlock;
  startOffset: number;
  endOffset: number;
  lookupText: string;
}

interface ChunkParams {
  content: string;
  documentId: string;
  documentTitle: string;
  categoryId?: string | null;
  authorId?: string | null;
  teamId?: string | null;
  docStatus?: number | null;
  isPublic?: boolean | null;
  visibility?: string | null;
  allowedRoleCodes?: string[];
  allowedUserIds?: string[];
  allowedTeamIds?: string[];
  permissionVersion?: number | null;
  publishTime?: string | null;
  parserProvider?: string | null;
  parserMeta?: Record<string, unknown> | null;
  /** MinerU content_list 归一化后的结构块，用于把页码/bbox/版面类型对齐到 chunk。 */
  parseBlocks?: unknown[] | null;
  workbookTables?: WorkbookTable[];
  /** 内部字段：parseBlocks 在正文中的定位结果，由 chunk() 初始化后向下传递。 */
  locatedParseBlocks?: LocatedParseBlock[];
  /** 当前正文版本号，会透传到 RAG / KG 索引产物，便于判断索引是否过期。 */
  contentVersion?: number | null;
  /** 当前构建批次 ID，会透传到 chunk，便于日志、ES、Neo4j 串联排障。 */
  buildId?: string | null;
}

export interface ParentChildChunkResult {
  parents: DocumentChunk[];
  children: DocumentChunk[];
}

/**
 * 文档分块服务（基于 LangChain RecursiveCharacterTextSplitter / markdown）
 *
 * <p>为什么要分块？</p>
 * RAG 不能整篇文档直接向量化或喂给 LLM：
 * - Embedding 有长度上限，超长会被截断丢信息
 * - 检索时需要「段落级」命中，整篇召回噪声太大
 *
 * <p>分块策略：</p>
 * <ol>
 *   <li>用 Markdown 感知分隔符（标题 / 代码块 / 段落…）递归切分</li>
 *   <li>先识别 fenced code block / Markdown table，避免被普通文本规则切坏</li>
 *   <li>用 js-tiktoken 按模型 tokenizer 计数，控制块大小与重叠</li>
 *   <li>维护完整 Markdown 标题路径，跨块继承并前缀补全</li>
 *   <li>合并过短块、兜底拆分超长块，并记录原文 offset / contentHash 方便追溯</li>
 * </ol>
 *
 * <p>配置：</p>
 * - RAG_CHUNK_SIZE：目标 token 数（默认 512）
 * - RAG_CHUNK_OVERLAP：重叠 token 数（默认 64）
 */
@Injectable()
export class ChunkingService {
  private readonly logger = new Logger(ChunkingService.name);
  private readonly splitter: RecursiveCharacterTextSplitter;
  private readonly chunkSizeTokens: number;
  private readonly tokenizer: Tiktoken;
  private readonly pipelineConfig: PipelineConfig;

  /** 过短块会优先尝试合并，避免大量碎片 chunk 浪费 embedding 并降低召回稳定性。 */
  private static readonly MIN_CHUNK_TOKENS = 80;

  /** 匹配块内第一行 Markdown ATX 标题，用来判断当前 chunk 是否已经自带标题上下文。 */
  private static readonly HEADING_LINE = /^(#{1,6})\s+(.+?)\s*#*\s*$/m;
  /** 全局匹配 chunk 内所有 ATX 标题，用来维护完整标题栈。 */
  private static readonly HEADING_LINES = /^(#{1,6})\s+(.+?)\s*#*\s*$/gm;
  /** 超长块兜底拆分时优先按中文/英文句末标点和换行切开。 */
  private static readonly SENTENCE_BREAK = /(?<=[。！？!?；;])\s+|\n+/;
  private static readonly FENCED_CODE_BLOCK = /```[\s\S]*?```/g;
  private static readonly HTML_TABLE_BLOCK = /<table[\s\S]*?<\/table>/gi;
  private static readonly TABLE_SEPARATOR =
    /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;

  constructor(config: ConfigService) {
    const pipelineConfig = config.get<PipelineConfig>(
      PIPELINE_CONFIG_NAMESPACE,
    );

    if (!pipelineConfig) {
      throw new Error('Pipeline 配置未加载');
    }
    this.pipelineConfig = pipelineConfig;

    const {
      childChunkSizeTokens,
      chunkSizeTokens,
      chunkOverlapTokens,
      tokenizerModel,
    } = pipelineConfig.chunking;

    this.chunkSizeTokens = childChunkSizeTokens ?? chunkSizeTokens;
    this.tokenizer = this.createTokenizer(tokenizerModel);

    /*
     * LangChain splitter 负责“结构优先”的初切：
     * - chunkSize/chunkOverlap 的单位由 lengthFunction 决定，这里是模型 token 数；
     * - keepSeparator=true 保留标题/换行等 Markdown 结构，避免 chunk 脱离上下文；
     * - 内置 markdown 分隔符未含 H1（\n# ），补上以免一级标题不切分。
     */
    this.splitter = new RecursiveCharacterTextSplitter({
      chunkSize: chunkSizeTokens,
      chunkOverlap: chunkOverlapTokens,
      lengthFunction: (text) => this.countTokens(text),
      keepSeparator: true, // 分隔符尽量保持在分块中
      separators: [
        '\n# ',
        ...RecursiveCharacterTextSplitter.getSeparatorsForLanguage('markdown'),
      ],
    });
  }

  /**
   * 将一篇文档正文切成可索引的 DocumentChunk 列表。
   *
   * @param params.content  Markdown 正文
   * @param params.documentId 文档雪花 ID（写入 chunk 元数据，供按文档删除）
   * @param params.documentTitle 文档标题（检索展示用）
   * @returns 分块结果；内容为空时返回 []
   */
  async chunk(params: ChunkParams): Promise<DocumentChunk[]> {
    const { content, documentId } = params;

    if (!content?.trim()) {
      this.logger.warn(`文档内容为空，跳过分块：documentId=${documentId}`);

      return [];
    }

    /*
     * 第一阶段：先扫描 Markdown 保护块。
     * - fenced code block 要保持代码整体结构，不能按普通段落拆碎；
     * - Markdown table 要尽量保留表头/分隔行/数据行关系。
     *
     * 第二阶段：普通文本交给 RecursiveCharacterTextSplitter；
     * 保护块交给专门的按行分块器。
     */
    const context: ChunkParams = {
      ...params,
      locatedParseBlocks: this.locateParseBlocks(content, params.parseBlocks),
    };
    const blocks = this.extractMarkdownBlocks(content);
    const chunks: DraftChunk[] = [];
    const headingStack: string[] = [];

    for (const block of blocks) {
      chunks.push(
        ...(await this.chunkMarkdownBlock(block, headingStack, context)),
      );
    }

    /*
     * 后处理顺序：
     * 1. mergeShortChunks：先减少过短碎片；
     * 2. splitOversizedChunks：合并后若超过 token 上限，再兜底拆开；
     * 3. finalizeChunks：最后统一生成稳定 chunkId / chunkIndex / totalChunks。
     */
    const normalizedChunks = this.finalizeChunks(
      this.splitOversizedChunks(this.mergeShortChunks(chunks)),
      documentId,
    );

    this.logger.debug(
      `文档分块完成：documentId=${documentId}, totalChunks=${normalizedChunks.length}, avgTokens=${this.averageTokens(normalizedChunks)}`,
    );

    return normalizedChunks;
  }

  /**
   * 父子分块：先按子块大小完成结构化切分，再将相邻子块聚合为父块。
   * 父块不做 embedding，仅用于命中后补充更完整的上下文；子块仍是唯一召回单元。
   */
  async chunkParentChild(params: ChunkParams): Promise<ParentChildChunkResult> {
    // MQ 消费者和 HTTP 共用进程；长文档的分词与分块必须离开主事件循环。
    if (isMainThread && params.content.length > 100_000) {
      return new Promise<ParentChildChunkResult>((resolve, reject) => {
        let received = false;
        const worker = new Worker(join(__dirname, 'chunking.worker.js'), {
          workerData: {
            params,
            config: { chunking: this.pipelineConfig.chunking },
          },
        });
        const timeout = setTimeout(() => {
          void worker.terminate();
          reject(new Error('文档分块超时'));
        }, 120_000);
        const clear = () => clearTimeout(timeout);
        worker.once('message', (result: ParentChildChunkResult) => {
          received = true;
          clear();
          resolve(result);
        });
        worker.once('error', (error) => {
          clear();
          reject(error);
        });
        worker.once('exit', (code) => {
          clear();
          if (!received) reject(new Error(`分块工作线程未返回结果：${code}`));
        });
      });
    }
    const children = await this.chunk(params);
    if (!children.length) return { parents: [], children: [] };
    if (this.pipelineConfig.chunking.parentChildEnabled === false) {
      return {
        parents: [],
        children: children.map((chunk) => ({ ...chunk, chunkLevel: 'child' })),
      };
    }

    const parentTarget = Number(
      this.pipelineConfig.chunking.parentChunkSizeTokens ?? 1600,
    );
    const parentMax = Math.max(parentTarget + 400, 2200);
    const groups: DocumentChunk[][] = [];
    let current: DocumentChunk[] = [];
    let currentTokens = 0;
    let currentSection = '';

    for (const child of children) {
      const section = (child.headingPath ?? '')
        .split(' > ')
        .slice(0, 2)
        .join(' > ');
      const startsNewSection = Boolean(
        current.length &&
        section &&
        currentSection &&
        section !== currentSection,
      );
      if (
        current.length &&
        ((currentTokens >= parentTarget && startsNewSection) ||
          currentTokens + child.tokenCount > parentMax)
      ) {
        groups.push(current);
        current = [];
        currentTokens = 0;
        currentSection = '';
      }
      if (!current.length) currentSection = section;
      current.push(child);
      currentTokens += child.tokenCount;
    }
    if (current.length) groups.push(current);

    const parents: DocumentChunk[] = groups.map((group, parentIndex) => {
      const first = group[0];
      const content = group.map((chunk) => chunk.content).join('\n\n');
      return {
        ...first,
        chunkId: this.hash(`${params.documentId}:parent:${parentIndex}`),
        content,
        contentHash: this.hash(content),
        tokenCount: this.countTokens(content),
        chunkLevel: 'parent',
        parentChunkId: null,
        parentIndex,
        childIndex: null,
        chunkIndex: parentIndex,
        totalChunks: groups.length,
        sourceStartOffset: group[0].sourceStartOffset,
        sourceEndOffset:
          group.at(-1)?.sourceEndOffset ?? group[0].sourceEndOffset,
      };
    });

    const normalizedChildren = children.map((child, index) => {
      const parentIndex = groups.findIndex((group) => group.includes(child));
      return {
        ...child,
        chunkLevel: 'child' as const,
        parentChunkId: parents[parentIndex]?.chunkId ?? null,
        parentIndex,
        childIndex: groups[parentIndex]?.indexOf(child) ?? index,
      };
    });

    this.logger.log(
      `父子分块完成：documentId=${params.documentId}, parents=${parents.length}, children=${normalizedChildren.length}`,
    );
    return { parents, children: normalizedChildren };
  }

  private locateParseBlocks(
    content: string,
    parseBlocks?: unknown[] | null,
  ): LocatedParseBlock[] {
    if (!Array.isArray(parseBlocks) || !parseBlocks.length) return [];

    const located: LocatedParseBlock[] = [];
    let cursor = 0;

    for (const rawBlock of parseBlocks) {
      const block = this.toParsedBlock(rawBlock);
      if (!block) continue;

      const lookupText = this.pickBlockLookupText(block);
      if (!lookupText) continue;

      let startOffset = content.indexOf(lookupText, cursor);
      if (startOffset < 0) {
        startOffset = content.indexOf(lookupText);
      }
      if (startOffset < 0) continue;

      const endOffset = startOffset + lookupText.length;
      located.push({
        block,
        startOffset,
        endOffset,
        lookupText,
      });
      cursor = endOffset;
    }

    return located;
  }

  private toParsedBlock(value: unknown): ParsedBlock | null {
    if (!value || typeof value !== 'object') return null;

    return value as ParsedBlock;
  }

  private pickBlockLookupText(block: ParsedBlock): string | null {
    /*
     * MinerU 的 Markdown 主体通常由 text/tableHtml/image path 拼出来：
     * - text/header/footer：直接匹配 content；
     * - table：优先匹配 tableHtml；
     * - image：Markdown 中一般是 ![](images/xxx.jpg)，因此优先匹配图片 Markdown。
     */
    const candidates = [
      block.assetPath ? `![](${block.assetPath})` : null,
      block.tableHtml,
      block.content,
      block.assetPath,
    ]
      .filter((item): item is string => Boolean(item?.trim()))
      .map((item) => item.trim())
      .sort((a, b) => b.length - a.length);

    return candidates[0] ?? null;
  }

  /**
   * 创建模型 tokenizer。
   *
   * 默认使用 EMBEDDING_TOKENIZER_MODEL 对应编码。
   * 如果当前 embedding 模型不是 tiktoken 已知模型（例如某些兼容 OpenAI API 的三方模型），
   * 回退到 cl100k_base。这样仍然使用真实 BPE tokenizer，而不是字符数估算。
   */
  private createTokenizer(model: string): Tiktoken {
    try {
      return encodingForModel(model as TiktokenModel);
    } catch {
      this.logger.warn(
        `Tokenizer 不支持模型 ${model}，已回退到 cl100k_base。可通过 EMBEDDING_TOKENIZER_MODEL 指定兼容模型`,
      );

      return getEncoding('cl100k_base');
    }
  }

  private countTokens(text: string): number {
    /*
     * tiktoken 的 encode 返回 BPE token id 列表。
     * Math.max(1, ...) 保证空白/极短文本在 splitter 里仍有最小长度，
     * 避免长度函数返回 0 导致边界处理异常。
     */
    return Math.max(1, this.tokenizer.encode(text).length);
  }

  /**
   * 根据 chunk 内出现的 Markdown 标题更新标题栈。
   *
   * 规则：
   * - 遇到 H2 会截断 H2 以下旧路径，并写入新的 H2；
   * - 遇到 H3 会保留 H1/H2，替换 H3 以下路径；
   * - 一个 chunk 内如果包含多个标题，会按出现顺序依次更新，最终指向该块最后一个标题。
   */
  private updateHeadingStack(headingStack: string[], text: string) {
    for (const match of text.matchAll(ChunkingService.HEADING_LINES)) {
      const level = match[1].length;
      const title = match[2].trim();

      headingStack.splice(level - 1);
      headingStack[level - 1] = title;
    }
  }

  private extractMarkdownBlocks(content: string): MarkdownBlock[] {
    const blocks: MarkdownBlock[] = [];
    let cursor = 0;
    const protectedMatches = [
      ...[...content.matchAll(ChunkingService.FENCED_CODE_BLOCK)].map(
        (match) => ({ match, type: 'code' as const }),
      ),
      ...[...content.matchAll(ChunkingService.HTML_TABLE_BLOCK)].map(
        (match) => ({ match, type: 'table' as const }),
      ),
    ].sort((a, b) => (a.match.index ?? 0) - (b.match.index ?? 0));

    for (const { match, type } of protectedMatches) {
      const protectedStart = match.index ?? 0;
      if (protectedStart < cursor) continue;

      const protectedEnd = protectedStart + match[0].length;

      this.pushTextAndTables(
        blocks,
        content.slice(cursor, protectedStart),
        cursor,
      );
      blocks.push({
        type,
        content: match[0],
        startOffset: protectedStart,
        endOffset: protectedEnd,
      });
      cursor = protectedEnd;
    }

    this.pushTextAndTables(blocks, content.slice(cursor), cursor);

    return blocks;
  }

  private pushTextAndTables(
    blocks: MarkdownBlock[],
    text: string,
    baseOffset: number,
  ) {
    if (!text) return;

    const lines = text.split(/(\n)/);
    const logicalLines: { content: string; start: number; end: number }[] = [];
    let offset = baseOffset;

    for (let i = 0; i < lines.length; i += 2) {
      const line = lines[i] ?? '';
      const newline = lines[i + 1] ?? '';
      logicalLines.push({
        content: `${line}${newline}`,
        start: offset,
        end: offset + line.length + newline.length,
      });
      offset += line.length + newline.length;
    }

    let textBuffer = '';
    let textStart = baseOffset;
    let i = 0;

    const flushText = () => {
      if (!textBuffer.trim()) {
        textBuffer = '';
        return;
      }

      blocks.push({
        type: 'text',
        content: textBuffer,
        startOffset: textStart,
        endOffset: textStart + textBuffer.length,
      });
      textBuffer = '';
    };

    while (i < logicalLines.length) {
      if (this.isTableStart(logicalLines, i)) {
        flushText();
        const tableStart = logicalLines[i].start;
        let tableContent = '';

        while (
          i < logicalLines.length &&
          this.isTableLine(logicalLines[i].content)
        ) {
          tableContent += logicalLines[i].content;
          i += 1;
        }

        blocks.push({
          type: 'table',
          content: tableContent,
          startOffset: tableStart,
          endOffset: tableStart + tableContent.length,
        });
        textStart = logicalLines[i]?.start ?? tableStart + tableContent.length;
        continue;
      }

      if (!textBuffer) textStart = logicalLines[i].start;
      textBuffer += logicalLines[i].content;
      i += 1;
    }

    flushText();
  }

  private isTableStart(
    lines: { content: string; start: number; end: number }[],
    index: number,
  ) {
    const current = lines[index]?.content ?? '';
    const next = lines[index + 1]?.content ?? '';

    return (
      this.isTableLine(current) &&
      ChunkingService.TABLE_SEPARATOR.test(next.trim())
    );
  }

  private isTableLine(line: string) {
    const trimmed = line.trim();

    return (
      (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2) ||
      (trimmed.includes('|') && trimmed.split('|').filter(Boolean).length >= 2)
    );
  }

  private async chunkMarkdownBlock(
    block: MarkdownBlock,
    headingStack: string[],
    params: ChunkParams,
  ): Promise<DraftChunk[]> {
    if (block.type === 'text') {
      return this.chunkTextBlock(block, headingStack, params);
    }

    return this.chunkProtectedBlock(block, headingStack, params);
  }

  private async chunkTextBlock(
    block: MarkdownBlock,
    headingStack: string[],
    params: ChunkParams,
  ): Promise<DraftChunk[]> {
    const texts = await this.splitter.splitText(block.content);
    const chunks: DraftChunk[] = [];
    let searchOffset = block.startOffset;

    for (const text of texts) {
      const trimmed = text.trim();
      if (!trimmed) continue;

      const sourceStartOffset = this.findSourceOffset(
        block.content,
        trimmed,
        searchOffset - block.startOffset,
      );
      const absoluteStart =
        sourceStartOffset >= 0
          ? block.startOffset + sourceStartOffset
          : searchOffset;
      const sourceEndOffset = absoluteStart + trimmed.length;
      searchOffset = Math.max(sourceEndOffset, searchOffset);

      this.updateHeadingStack(headingStack, trimmed);
      chunks.push(
        this.buildDraftChunk({
          rawContent: trimmed,
          blockType: 'text',
          headingStack,
          sourceStartOffset: absoluteStart,
          sourceEndOffset,
          params,
        }),
      );
    }

    return chunks;
  }

  private chunkProtectedBlock(
    block: MarkdownBlock,
    headingStack: string[],
    params: ChunkParams,
  ): DraftChunk[] {
    const trimmed = block.content.trim();
    if (!trimmed) return [];

    const chunks = this.splitProtectedBlockByLines(block, headingStack);

    return chunks.map((chunk) =>
      this.buildDraftChunk({
        rawContent: chunk.content,
        blockType: block.type,
        headingStack,
        sourceStartOffset: chunk.startOffset,
        sourceEndOffset: chunk.endOffset,
        params,
      }),
    );
  }

  private splitProtectedBlockByLines(
    block: MarkdownBlock,
    headingStack: string[],
  ): MarkdownBlock[] {
    const headingPath = headingStack.length ? headingStack.join(' > ') : null;
    const prefixTokens = headingPath
      ? this.countTokens(`${headingPath}\n\n`)
      : 0;

    if (
      this.countTokens(block.content) + prefixTokens <=
      this.chunkSizeTokens
    ) {
      return [block];
    }

    if (block.type === 'table') {
      return this.splitTableBlock(block, prefixTokens);
    }

    return this.splitCodeBlock(block, prefixTokens);
  }

  private splitTableBlock(block: MarkdownBlock, prefixTokens: number) {
    /**
     * 按“结构前缀 + 数据行”拆分表格保护块。
     *
     * 设计要点：
     * 1. 对 Markdown pipe table，前两行通常是表头和分隔线，后续每次 flush
     *    都会重新放入；对 HTML table，则按物理行处理，前置行作为保护上下文；
     * 2. 只在追加下一行会超过 chunkSizeTokens 时切块，避免拆断单行数据；
     * 3. prefixTokens 是 headingPath 预留的 token 数，必须计入上限，保证
     *    buildDraftChunk 追加章节路径后仍不会超过 Embedding 输入限制；
     * 4. startOffset/endOffset 沿用原 Markdown 行的绝对位置，用于引用证据和版面元数据匹配；
     * 5. 如果单行本身就超过上限，不在这里截断，交由后置 splitOversizedChunks 统一兜底。
     */
    const lines = this.linesWithOffsets(block);
    const [header, separator, ...rows] = lines;
    const chunks: MarkdownBlock[] = [];

    // 每个候选块从表头和分隔线开始，确保独立召回时仍能理解列名和列结构。
    let buffer = `${header?.content ?? ''}${separator?.content ?? ''}`;
    let bufferStart = header?.start ?? block.startOffset;
    let bufferEnd = separator?.end ?? block.startOffset;

    // 将当前缓冲区提交为一个表格块；空缓冲区不产生无效 chunk。
    const flush = () => {
      if (!buffer.trim()) return;
      chunks.push({
        type: 'table',
        content: buffer,
        startOffset: bufferStart,
        endOffset: bufferEnd,
      });
    };

    for (const row of rows) {
      const next = `${buffer}${row.content}`;

      // 只有当前缓冲区已经包含至少一行数据时才切块。
      // 这样可以避免“表头 + 分隔线”被单独 flush，且不会丢失当前 row。
      if (
        this.countTokens(next) + prefixTokens > this.chunkSizeTokens &&
        buffer.trim() !==
          `${header?.content ?? ''}${separator?.content ?? ''}`.trim()
      ) {
        flush();
        buffer = `${header?.content ?? ''}${separator?.content ?? ''}${row.content}`;
        bufferStart = header?.start ?? row.start;
        bufferEnd = row.end;
        continue;
      }

      // 当前行仍可放入本块，继续累加并同步绝对结束偏移。
      buffer = next;
      bufferEnd = row.end;
    }

    // 提交最后一批数据行；返回兜底保证异常表格至少保留原始块。
    flush();

    return chunks.length ? chunks : [block];
  }

  private splitCodeBlock(block: MarkdownBlock, prefixTokens: number) {
    /**
     * 按代码行拆分 fenced code block，并为每个子块补齐代码围栏。
     *
     * 代码不能像普通文本一样按标点递归切分，否则可能破坏缩进、语法和
     * Markdown 渲染边界。因此这里仅以“完整代码行”为最小拼接单元，实际
     * 长度同时计算 opening/closing fence 与 headingPath 的 token 开销。
     */
    const lines = this.linesWithOffsets(block);

    // 第一行作为 opening fence（例如 ```ts）；末行是完整 closing fence 时将其剥离。
    const opening = lines[0]?.content ?? '';
    const closing = lines.at(-1)?.content.trim().startsWith('```')
      ? (lines.at(-1)?.content ?? '')
      : '```\n';

    // 只遍历代码正文，避免把原始 closing fence 重复追加到每个子块。
    const body =
      closing === lines.at(-1)?.content ? lines.slice(1, -1) : lines.slice(1);
    const chunks: MarkdownBlock[] = [];

    // 每个子块都从 opening fence 开始；flush 时再补 closing fence。
    let buffer = opening;
    let bufferStart = lines[0]?.start ?? block.startOffset;
    let bufferEnd = lines[0]?.end ?? block.startOffset;

    const flush = () => {
      // 防止某个子块缺少 closing fence，保证下游仍按代码块处理。
      const content = buffer.endsWith(closing) ? buffer : `${buffer}${closing}`;
      chunks.push({
        type: 'code',
        content,
        startOffset: bufferStart,
        endOffset: bufferEnd,
      });
    };

    for (const line of body) {
      const next = `${buffer}${line.content}`;

      // 预先把 closing fence 和 headingPath 的 token 开销算入上限。
      // buffer !== opening 表示至少已有一行正文；首行过长时先保留，
      // 再交给 splitOversizedChunks/hardSplitByTokens 做最终硬拆分。
      if (
        this.countTokens(`${next}${closing}`) + prefixTokens >
          this.chunkSizeTokens &&
        buffer !== opening
      ) {
        flush();
        buffer = `${opening}${line.content}`;
        bufferStart = lines[0]?.start ?? line.start;
        bufferEnd = line.end;
        continue;
      }

      // 当前代码行仍能放入本块，继续累加并更新原文结束位置。
      buffer = next;
      bufferEnd = line.end;
    }

    // 提交最后一个子块；空代码体也会保留围栏，便于后续识别。
    flush();

    return chunks.length ? chunks : [block];
  }

  private linesWithOffsets(block: MarkdownBlock) {
    const parts = block.content.split(/(\n)/);
    const lines: { content: string; start: number; end: number }[] = [];
    let cursor = block.startOffset;

    for (let i = 0; i < parts.length; i += 2) {
      const line = parts[i] ?? '';
      const newline = parts[i + 1] ?? '';
      const content = `${line}${newline}`;

      if (!content) continue;
      lines.push({ content, start: cursor, end: cursor + content.length });
      cursor += content.length;
    }

    return lines;
  }

  private buildDraftChunk(args: {
    rawContent: string;
    blockType: ChunkBlockType;
    headingStack: string[];
    sourceStartOffset: number;
    sourceEndOffset: number;
    params: ChunkParams;
  }): DraftChunk {
    const heading = args.headingStack.at(-1) ?? null;
    const headingPath = args.headingStack.length
      ? args.headingStack.join(' > ')
      : null;
    let chunkContent = args.rawContent.trim();

    if (headingPath && !ChunkingService.HEADING_LINE.test(chunkContent)) {
      chunkContent = `${headingPath}\n\n${chunkContent}`;
    }
    const layoutMeta = this.pickLayoutMetadata({
      params: args.params,
      rawContent: args.rawContent,
      sourceStartOffset: args.sourceStartOffset,
      sourceEndOffset: args.sourceEndOffset,
    });

    const workbookTable = args.blockType === 'table'
      ? args.params.workbookTables?.find((table) =>
          table.startOffset <= args.sourceStartOffset &&
          args.sourceStartOffset < table.endOffset &&
          args.params.content.slice(table.endOffset, args.sourceEndOffset).trim() === '')
      : undefined;

    return {
      workbookTableStart: workbookTable?.startOffset,
      documentId: args.params.documentId,
      documentTitle: args.params.documentTitle,
      content: chunkContent,
      heading,
      headingPath,
      contentHash: this.hash(chunkContent),
      contentVersion: args.params.contentVersion ?? null,
      buildId: args.params.buildId ?? null,
      sourceStartOffset: Math.max(args.sourceStartOffset, 0),
      sourceEndOffset: args.sourceEndOffset,
      tokenCount: this.countTokens(chunkContent),
      blockType: args.blockType,
      layoutType: layoutMeta?.layoutType ?? null,
      textLevel: layoutMeta?.textLevel ?? null,
      pageNumber: layoutMeta?.pageNumber ?? null,
      pageIndex: layoutMeta?.pageIndex ?? null,
      bbox: layoutMeta?.bbox ?? null,
      parserProvider: args.params.parserProvider,
      parserMeta: args.params.parserMeta,
      categoryId: args.params.categoryId,
      authorId: args.params.authorId,
      teamId: args.params.teamId,
      docStatus: args.params.docStatus,
      isPublic: args.params.isPublic,
      visibility: args.params.visibility,
      allowedRoleCodes: args.params.allowedRoleCodes,
      allowedUserIds: args.params.allowedUserIds,
      allowedTeamIds: args.params.allowedTeamIds,
      permissionVersion: args.params.permissionVersion,
      publishTime: args.params.publishTime,
    };
  }

  private pickLayoutMetadata(args: {
    params: ChunkParams;
    rawContent: string;
    sourceStartOffset: number;
    sourceEndOffset: number;
  }): ParsedBlock | null {
    const locatedBlocks = args.params.locatedParseBlocks ?? [];
    if (!locatedBlocks.length) return null;

    const overlapping = locatedBlocks
      .map((entry) => ({
        entry,
        overlap:
          Math.min(args.sourceEndOffset, entry.endOffset) -
          Math.max(args.sourceStartOffset, entry.startOffset),
      }))
      .filter(({ overlap }) => overlap > 0)
      .sort((a, b) => b.overlap - a.overlap);

    if (overlapping[0]) {
      return overlapping[0].entry.block;
    }

    /*
     * 部分 MinerU block 在 Markdown 中会因为图片引用、标题前缀或空白归一化而无法精确定位。
     * offset 对齐失败时，用较短片段做兜底匹配；只取第一个命中的 block，避免强行猜测。
     */
    const normalizedChunk = this.normalizeForWeakMatch(args.rawContent);
    if (!normalizedChunk) return null;

    const weakMatched = locatedBlocks.find(({ lookupText }) => {
      const normalizedLookup = this.normalizeForWeakMatch(lookupText);
      if (!normalizedLookup) return false;

      const sample = normalizedLookup.slice(
        0,
        Math.min(80, normalizedLookup.length),
      );

      return (
        normalizedChunk.includes(sample) ||
        normalizedLookup.includes(normalizedChunk.slice(0, 80))
      );
    });

    return weakMatched?.block ?? null;
  }

  private normalizeForWeakMatch(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
  }

  private findSourceOffset(
    content: string,
    trimmed: string,
    fromOffset: number,
  ) {
    /*
     * 先用完整 trimmed 文本定位。
     * 如果因为 overlap、trim 或 splitter 保留分隔符导致完整匹配失败，
     * 再用前 80 个字符做一次弱匹配。offset 是检索证据追溯辅助信息，
     * 因此这里宁可给一个接近位置，也不让整条分块失败。
     */
    const exact = content.indexOf(trimmed, fromOffset);
    if (exact >= 0) return exact;

    const fallbackStart = trimmed.slice(0, Math.min(trimmed.length, 80));
    const fallback = content.indexOf(fallbackStart, fromOffset);

    return fallback;
  }

  private mergeShortChunks(
    chunks: Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[],
  ): Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[] {
    const merged: Omit<
      DocumentChunk,
      'chunkId' | 'chunkIndex' | 'totalChunks'
    >[] = [];

    for (const chunk of chunks) {
      const previous = merged.at(-1);
      const canMerge =
        previous &&
        previous.blockType === 'text' &&
        chunk.blockType === 'text' &&
        chunk.tokenCount < ChunkingService.MIN_CHUNK_TOKENS &&
        previous.headingPath === chunk.headingPath &&
        previous.pageNumber === chunk.pageNumber &&
        previous.layoutType === chunk.layoutType &&
        previous.tokenCount + chunk.tokenCount <= this.chunkSizeTokens;

      if (canMerge) {
        /*
         * 只合并同一 headingPath 下的普通文本短块，避免把两个章节的语义硬揉在一起，
         * 也避免把已经被保护的表格/代码块重新合进普通段落里。
         * 合并后同步更新 hash/tokenCount/sourceEndOffset，保证后续 ES 元数据仍对应最终文本。
         */
        previous.content = `${previous.content}\n\n${chunk.content}`;
        previous.sourceEndOffset = chunk.sourceEndOffset;
        previous.contentHash = this.hash(previous.content);
        previous.tokenCount = this.countTokens(previous.content);
        continue;
      }

      merged.push({ ...chunk });
    }

    return merged;
  }

  private splitOversizedChunks(
    chunks: Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[],
  ): Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[] {
    // splitter 理论上会控制大小；这里是防御层，处理表格/长代码/长句等极端内容。
    return chunks.flatMap((chunk) => {
      if (chunk.tokenCount <= this.chunkSizeTokens) return [chunk];

      return this.splitOversizedChunk(chunk);
    });
  }

  private splitOversizedChunk(
    chunk: Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>,
  ): Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[] {
    /*
     * 超长块优先按语义较自然的边界拆：
     * - 中文/英文句末标点后的空白；
     * - Markdown 换行。
     * 如果单个 part 仍然超过上限，再交给 hardSplitByTokens 做字符级兜底。
     */
    const parts = chunk.content
      .split(ChunkingService.SENTENCE_BREAK)
      .map((part) => part.trim())
      .filter(Boolean);

    const result: Omit<
      DocumentChunk,
      'chunkId' | 'chunkIndex' | 'totalChunks'
    >[] = [];
    let buffer = '';
    let bufferStart = chunk.sourceStartOffset;
    let cursor = chunk.sourceStartOffset;

    const pushBuffer = () => {
      const content = buffer.trim();
      if (!content) return;

      const tokenCount = this.countTokens(content);
      result.push({
        ...chunk,
        content,
        contentHash: this.hash(content),
        sourceStartOffset: bufferStart,
        sourceEndOffset: cursor,
        tokenCount,
      });
      /*
       * cursor/source offset 在超长兜底拆分里是近似值：
       * content 可能已经带 headingPath 前缀，且 split 会去掉分隔符。
       * 它用于定位和排查，不作为原文切片的强一致边界。
       */
      buffer = '';
      bufferStart = cursor;
    };

    for (const part of parts) {
      const next = buffer ? `${buffer}\n${part}` : part;

      if (this.countTokens(next) > this.chunkSizeTokens && buffer) {
        pushBuffer();
      }

      if (this.countTokens(part) > this.chunkSizeTokens) {
        for (const hardPart of this.hardSplitByTokens(part)) {
          buffer = hardPart;
          cursor += hardPart.length;
          pushBuffer();
        }
        continue;
      }

      buffer = buffer ? `${buffer}\n${part}` : part;
      cursor += part.length;
    }

    pushBuffer();

    return result.length ? result : [chunk];
  }

  private hardSplitByTokens(text: string): string[] {
    /*
     * 最后的防线：如果某个句子/表格单元/长代码行本身超过 token 上限，
     * 就逐字符累积，确保每个结果都不超过 chunkSizeTokens。
     * 这一步会牺牲语义完整性，但可以避免 embedding 请求因超长失败。
     */
    const parts: string[] = [];
    let buffer = '';

    for (const char of text) {
      const next = buffer + char;

      if (this.countTokens(next) > this.chunkSizeTokens && buffer) {
        parts.push(buffer);
        buffer = char;
        continue;
      }

      buffer = next;
    }

    if (buffer) parts.push(buffer);

    return parts;
  }

  private finalizeChunks(
    chunks: Omit<DocumentChunk, 'chunkId' | 'chunkIndex' | 'totalChunks'>[],
    documentId: string,
  ): DocumentChunk[] {
    const totalChunks = chunks.length;

    return chunks.map((chunk, index) => ({
      ...chunk,
      /*
       * chunkId 仍然基于 documentId + 最终 index，确保同一文档完整重建时 ID 稳定。
       * 注意：如果中间内容插入导致后续 index 变化，后续 chunkId 也会变化；
       * 当前流程重建前会按 document_id 删除旧块，所以不会残留旧 ID。
       */
      chunkId: this.hash(`${documentId}:${index}`),
      chunkIndex: index,
      totalChunks,
    }));
  }

  private hash(value: string) {
    // 统一使用 sha256 前 64 位；既用于 chunkId，也用于 contentHash。
    return createHash('sha256').update(value).digest('hex').slice(0, 64);
  }

  private averageTokens(chunks: DocumentChunk[]) {
    if (!chunks.length) return 0;

    const total = chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0);

    return Math.round(total / chunks.length);
  }
}

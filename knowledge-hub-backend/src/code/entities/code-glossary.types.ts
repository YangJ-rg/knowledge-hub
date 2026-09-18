/** 同步时生成的仓库级“业务词 → 代码锚点”词典条目。 */
export interface StoredCodeGlossaryEntry {
  term: string;
  codeTerms: string[];
  paths: string[];
  symbolNames: string[];
  summary: string;
}

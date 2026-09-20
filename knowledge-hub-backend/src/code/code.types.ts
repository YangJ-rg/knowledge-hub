export type CodeLanguage =
  'java' | 'typescript' | 'javascript' | 'vue' | 'react';

export interface ParsedCodeSymbol {
  relativePath: string;
  language: CodeLanguage;
  symbolKind: 'class' | 'function' | 'method' | 'component' | 'endpoint';
  name: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  signature: string;
  content: string;
  imports: string[];
}

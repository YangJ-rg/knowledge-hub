import { Injectable } from '@nestjs/common';
import { extname } from 'path';
import type { CodeLanguage, ParsedCodeSymbol } from './code.types';

/**
 * 轻量、零执行的结构提取器。
 *
 * 它只读取源码文本并识别常见声明，不加载项目模块、不运行 npm/maven、不编译 Java。
 * 对复杂泛型、宏或动态分发会保守地漏掉关系；因此关系上会标记 inferred，不能当作运行时追踪。
 */
@Injectable()
export class CodeStaticParserService {
  parse(relativePath: string, source: string): ParsedCodeSymbol[] {
    const language = this.languageOf(relativePath);
    if (!language) return [];

    const lines = source.split(/\r?\n/);
    const imports = lines
      .filter((line) => /^\s*(import|require\s*\()/.test(line))
      .slice(0, 80)
      .map((line) => line.trim());
    const symbols: ParsedCodeSymbol[] = [];
    const classNameByLine: Array<{ at: number; name: string }> = [];
    const add = (
      lineIndex: number,
      kind: ParsedCodeSymbol['symbolKind'],
      name: string,
      contentOverride?: string,
    ) => {
      if (
        !name ||
        symbols.some(
          (item) => item.startLine === lineIndex + 1 && item.name === name,
        )
      )
        return;
      const className = [...classNameByLine]
        .reverse()
        .find((item) => item.at <= lineIndex)?.name;
      const endIndex = this.findBlockEnd(lines, lineIndex);
      // Swagger/OpenAPI、ORM 和鉴权注解通常位于声明上方。把连续注解块纳入
      // 有界片段，业务词候选提取器才能将 summary/comment 与真实符号绑定。
      const evidenceStartIndex = this.findLeadingAnnotationStart(
        lines,
        lineIndex,
      );
      const startLine = evidenceStartIndex + 1;
      const endLine = Math.min(lines.length, Math.max(startLine, endIndex + 1));
      symbols.push({
        relativePath,
        language,
        symbolKind: kind,
        name,
        qualifiedName:
          className && kind !== 'class' ? `${className}.${name}` : name,
        startLine,
        endLine,
        signature: lines[lineIndex].trim().slice(0, 500),
        // 有界片段既控制索引体积，也避免把整份文件直接塞进模型上下文。
        content:
          contentOverride ??
          lines
            .slice(
              evidenceStartIndex,
              Math.min(endIndex + 1, evidenceStartIndex + 90),
            )
            .join('\n'),
        imports,
      });
    };

    lines.forEach((line, index) => {
      const classMatch = line.match(
        /\b(class|interface|enum)\s+([A-Za-z_$][\w$]*)/,
      );
      if (classMatch) {
        classNameByLine.push({ at: index, name: classMatch[2] });
        add(index, 'class', classMatch[2]);
      }
      const vueComponent =
        language === 'vue' && line.match(/<script\b|defineComponent\s*\(/);
      if (vueComponent)
        add(
          index,
          'component',
          this.basename(relativePath),
          language === 'vue' ? this.vueComponentContent(lines) : undefined,
        );
      const endpoint = line.match(
        /@(Get|Post|Put|Patch|Delete|Request)(?:Mapping)?\s*\(([^)]*)\)/,
      );
      if (endpoint)
        add(
          index,
          'endpoint',
          `${endpoint[1]} ${endpoint[2].replace(/[\x27"`]/g, '').trim() || '/'}`,
        );
      const functionMatch =
        line.match(/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/) ??
        line.match(
          /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
        ) ??
        line.match(
          /^\s*(?:public|private|protected)?\s*(?:static\s+)?(?:async\s+)?[\w<>, ?]+\s+([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*\{/,
        ) ??
        // Vue 2 Options API 与很多旧版 JavaScript 模块会把业务逻辑写成
        // computed: { isShowVipEntry() {} } 或 methods: { submit() {} }。
        // 这类对象简写没有 return type，不能被上面的 Java/TypeScript 方法规则识别；
        // 若不单独处理，最重要的页面展示条件只会以模糊的“组件”片段入库。
        (language === 'vue' || language === 'javascript'
          ? line.match(/^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^;]*\)\s*\{/)
          : null);
      if (
        functionMatch &&
        !['if', 'for', 'while', 'switch', 'catch'].includes(functionMatch[1])
      ) {
        add(index, 'function', functionMatch[1]);
      }
    });
    return symbols;
  }

  private languageOf(relativePath: string): CodeLanguage | null {
    const extension = extname(relativePath).toLowerCase();
    if (extension === '.java') return 'java';
    if (extension === '.vue') return 'vue';
    if (extension === '.tsx' || extension === '.jsx') return 'react';
    if (extension === '.ts') return 'typescript';
    if (extension === '.js') return 'javascript';
    return null;
  }

  private basename(relativePath: string) {
    return (
      relativePath
        .split('/')
        .pop()
        ?.replace(/\.[^.]+$/, '') || 'Component'
    );
  }

  private findBlockEnd(lines: string[], start: number) {
    let depth = 0;
    let opened = false;
    for (
      let index = start;
      index < Math.min(lines.length, start + 180);
      index += 1
    ) {
      for (const character of lines[index]) {
        if (character === '{') {
          depth += 1;
          opened = true;
        }
        if (character === '}') depth -= 1;
      }
      if (opened && depth <= 0) return index;
    }
    return Math.min(lines.length - 1, start + 60);
  }

  private findLeadingAnnotationStart(lines: string[], declaration: number) {
    let start = declaration;
    let foundAnnotation = false;
    for (
      let index = declaration - 1;
      index >= 0 && declaration - index <= 12;
      index -= 1
    ) {
      const line = lines[index].trim();
      if (!line) break;
      if (line.startsWith('@')) {
        foundAnnotation = true;
        start = index;
        continue;
      }
      // 支持 @Operation(...) 这类多行注解；在遇到普通语句或上一个代码块时停止。
      if (
        /^[)}\],]/.test(line) ||
        /^[A-Za-z_$][\w$]*\s*=/.test(line) ||
        /^["'`{]/.test(line)
      ) {
        continue;
      }
      break;
    }
    return foundAnnotation ? start : declaration;
  }

  /**
   * Vue 组件的入口逻辑可能跨越 template、script 和 methods。组件符号额外
   * 保存一段受限的 template+script 内容，供事件关系提取使用；普通函数仍
   * 保持 90 行上限，避免把整份源码塞进索引。
   */
  private vueComponentContent(lines: string[]) {
    const templateStart = lines.findIndex((line) => /<template\b/i.test(line));
    const start = templateStart >= 0 ? templateStart : 0;
    const scriptEnd = lines.findIndex(
      (line, index) => index > start && /<\/script\s*>/i.test(line),
    );
    const end =
      scriptEnd >= 0 ? scriptEnd + 1 : Math.min(lines.length, start + 500);
    return lines.slice(start, Math.min(end, start + 500)).join('\n');
  }
}

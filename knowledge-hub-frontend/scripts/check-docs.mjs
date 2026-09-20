import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { glossaryEntries } from '../src/docs/glossary.js';
import {
  enumerationEntries,
  enumerationGroups,
} from '../src/docs/enumerations.js';
import { scoreReferences } from '../src/docs/scores.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDirectory = path.join(projectRoot, 'src/docs/content');
const registryPath = path.join(projectRoot, 'src/docs/index.js');
const markdownFiles = (await readdir(docsDirectory))
  .filter((filename) => filename.endsWith('.md'))
  .sort();
const registry = await readFile(registryPath, 'utf8');
const errors = [];
const glossaryIds = new Set();
const glossaryAliases = new Set();
const enumerationFields = new Set();
const enumerationSectionIds = new Set();
const scoreAliases = new Set();
const markdownBySlug = new Map();

for (const filename of markdownFiles) {
  markdownBySlug.set(
    filename.replace(/\.md$/, ''),
    await readFile(path.join(docsDirectory, filename), 'utf8'),
  );
}

for (const entry of glossaryEntries) {
  if (!entry.id || !entry.term || !entry.chinese || !entry.meaning || !entry.projectUsage) {
    errors.push(`术语字典条目字段不完整: ${entry.id || entry.term || '未知条目'}`);
  }
  if (!/^[a-z0-9-]+$/.test(entry.id)) {
    errors.push(`术语字典 ID 格式无效: ${entry.id}`);
  }
  if (glossaryIds.has(entry.id)) errors.push(`术语字典 ID 重复: ${entry.id}`);
  glossaryIds.add(entry.id);

  for (const alias of [entry.term, ...entry.aliases]) {
    const normalized = alias.toLocaleLowerCase('en-US');
    if (glossaryAliases.has(normalized)) {
      errors.push(`术语或别名重复: ${alias}`);
    }
    glossaryAliases.add(normalized);
  }
}

for (const group of enumerationGroups) {
  const normalizedField = group.field.toLocaleLowerCase('en-US');
  if (!group.id || !group.title || !group.field || !group.description || !group.source) {
    errors.push(`枚举分组字段不完整: ${group.id || group.field || '未知分组'}`);
  }
  if (enumerationFields.has(normalizedField)) {
    errors.push(`枚举字段重复: ${group.field}`);
  }
  enumerationFields.add(normalizedField);
}

for (const entry of enumerationEntries) {
  if (!entry.value || !entry.chinese || !entry.meaning || !entry.behavior) {
    errors.push(`枚举值字段不完整: ${entry.field}=${entry.value}`);
  }
  if (!/^[a-z0-9-]+$/.test(entry.sectionId)) {
    errors.push(`枚举锚点格式无效: ${entry.sectionId}`);
  }
  if (enumerationSectionIds.has(entry.sectionId)) {
    errors.push(`枚举锚点重复: ${entry.sectionId}`);
  }
  enumerationSectionIds.add(entry.sectionId);
}

const scoringContent = markdownBySlug.get('scoring-system') ?? '';
for (const reference of scoreReferences) {
  if (!reference.sectionId || !reference.aliases?.length) {
    errors.push(`评分引用字段不完整: ${reference.sectionId || '未知评分'}`);
    continue;
  }
  if (!new RegExp(`\\{#${reference.sectionId}\\}`, 'i').test(scoringContent)) {
    errors.push(`评分引用目标锚点不存在: scoring-system.md#${reference.sectionId}`);
  }
  for (const alias of reference.aliases) {
    const normalized = alias.toLocaleLowerCase('en-US');
    if (scoreAliases.has(normalized)) errors.push(`评分引用别名重复: ${alias}`);
    scoreAliases.add(normalized);
  }
}

for (const filename of markdownFiles) {
  const content = markdownBySlug.get(filename.replace(/\.md$/, ''));
  if (!content.match(/^#\s+\S+/m)) {
    errors.push(`${filename}: 缺少一级标题`);
  }
  if ((content.match(/^```/gm) ?? []).length % 2 !== 0) {
    errors.push(`${filename}: 代码块围栏未闭合`);
  }
  if (!registry.includes(`./content/${filename}?raw`)) {
    errors.push(`${filename}: 未注册到 src/docs/index.js`);
  }

  for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+\.md)(?:#([a-z0-9-]+))?\)/gi)) {
    const linkedFilename = match[1].split('/').pop();
    if (!markdownFiles.includes(linkedFilename)) {
      errors.push(`${filename}: 文档链接目标不存在 ${match[1]}`);
      continue;
    }
    if (match[2]) {
      const linkedContent = markdownBySlug.get(linkedFilename.replace(/\.md$/, ''));
      if (!new RegExp(`\\{#${match[2]}\\}`, 'i').test(linkedContent)) {
        errors.push(`${filename}: 文档链接目标锚点不存在 ${linkedFilename}#${match[2]}`);
      }
    }
  }

  const explicitHeadingIds = new Set();
  for (const match of content.matchAll(/^#{1,6}\s+.+?\s+\{#([a-z0-9-]+)\}\s*$/gim)) {
    if (explicitHeadingIds.has(match[1])) {
      errors.push(`${filename}: 显式标题锚点重复 ${match[1]}`);
    }
    explicitHeadingIds.add(match[1]);
  }

  for (const match of content.matchAll(
    /^\s*%%\s*@link\s+[a-z][\w-]*\s+#\/docs\/([a-z0-9-]+)\?section=([a-z0-9%-]+)(?:\s+"[^"]+")?\s*$/gim,
  )) {
    const targetContent = markdownBySlug.get(match[1]);
    const sectionId = decodeURIComponent(match[2]);
    if (!targetContent) {
      errors.push(`${filename}: 流程节点目标文档不存在 ${match[1]}`);
    } else if (!new RegExp(`\\{#${sectionId}\\}`, 'i').test(targetContent)) {
      errors.push(`${filename}: 流程节点目标锚点不存在 ${match[1]}#${sectionId}`);
    }
  }

  for (const [diagramIndex, diagram] of extractMermaidFlowcharts(content).entries()) {
    const nodeIds = new Set();
    const linkedNodeIds = new Set();
    const lines = diagram.split('\n');

    for (const line of lines) {
      const trimmed = line.trim();
      if (
        !trimmed ||
        trimmed.startsWith('%%') ||
        /^(flowchart|subgraph|end|direction|classDef|class|style|linkStyle)\b/i.test(
          trimmed,
        )
      ) {
        continue;
      }
      // Mermaid 标签中经常包含 parse()、judge() 等函数名。先移除双引号
      // 标签内容，避免把这些展示文本误判为可点击的节点 ID。
      const syntaxOnlyLine = line.replace(/"(?:[^"\\]|\\.)*"/g, '""');
      for (const match of syntaxOnlyLine.matchAll(
        /\b([a-z][\w-]*)\s*(?=\[|\{|\()/gi,
      )) {
        nodeIds.add(match[1]);
      }
    }

    for (const match of diagram.matchAll(
      /^\s*%%\s*@link\s+([a-z][\w-]*)\s+(#\/docs\/[a-z0-9-]+(?:\?section=[a-z0-9%-]+)?)\s*(?:"[^"]+")?\s*$/gim,
    )) {
      const nodeId = match[1];
      if (linkedNodeIds.has(nodeId)) {
        errors.push(
          `${filename}: 第 ${diagramIndex + 1} 个流程图节点链接重复 ${nodeId}`,
        );
      }
      linkedNodeIds.add(nodeId);
      if (!match[2].includes('?section=')) {
        errors.push(
          `${filename}: 第 ${diagramIndex + 1} 个流程图节点 ${nodeId} 未链接到详细章节`,
        );
      }
    }

    for (const nodeId of nodeIds) {
      if (!linkedNodeIds.has(nodeId)) {
        errors.push(
          `${filename}: 第 ${diagramIndex + 1} 个流程图节点缺少详情链接 ${nodeId}`,
        );
      }
    }
    for (const nodeId of linkedNodeIds) {
      if (!nodeIds.has(nodeId)) {
        errors.push(
          `${filename}: 第 ${diagramIndex + 1} 个流程图链接指向不存在节点 ${nodeId}`,
        );
      }
    }
  }
}

if (errors.length) {
  console.error(`说明文档检查失败（${errors.length} 项）：`);
  errors.forEach((error) => console.error(`- ${error}`));
  process.exitCode = 1;
} else {
  console.log(
    `说明文档检查通过：${markdownFiles.length + 2} 篇文档，${glossaryEntries.length} 个术语，${enumerationEntries.length} 个枚举值，${scoreReferences.length} 个评分引用`,
  );
}

function extractMermaidFlowcharts(content) {
  const diagrams = [];
  for (const match of String(content ?? '').matchAll(
    /^```mermaid\s*\n([\s\S]*?)^```\s*$/gim,
  )) {
    const source = match[1];
    if (/^\s*flowchart\b/im.test(source)) diagrams.push(source);
  }
  return diagrams;
}

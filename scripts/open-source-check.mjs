#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const patterns = [
  'AKIA[0-9A-Z]{16}',
  'gh[pousr]_[A-Za-z0-9_]{20,}',
  'sk-[A-Za-z0-9]{20,}',
  '-----BEGIN (RSA |EC |OPENSSH |)?PRIVATE KEY-----',
  'AIza[0-9A-Za-z_-]{35}',
];
// 上游 Mem0 的固定测试夹具故意包含假凭据，用于验证脱敏实现；仅允许这两条精确路径。
const reviewedFixturePaths = new Set([
  'knowledge-hub-backend/mem0/integrations/agent-plugin-core/typescript/tests/lifecycle.test.ts',
  'knowledge-hub-backend/mem0/integrations/claude-code-plugin/tests/test_memory_core.py',
]);
const forbiddenPaths = /(^|\/)(\.env($|\.)|id_rsa($|\.)|credentials?($|\.)|secrets?($|\.)|.*\.(pem|key|p12|pfx))$/i;
const curlDocumentationPath = /(^|\/)(curl\.md|docs\/.*\.mdx?)$/i;
const curlBasicAuth = /\bcurl\b[^\n]*(?:\s-u\s|\s--user\s)/i;

function isForbiddenPath(file) {
  if (/(^|\/)\.env\.(example|sample|template)$/i.test(file)) return false;
  return forbiddenPaths.test(file);
}

function run(args, allowFailure = false) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  }
  return result;
}

function trackedFiles(revision) {
  return run(['ls-tree', '-r', '--name-only', revision]).stdout.split('\n').filter(Boolean);
}

const revisions = run(['rev-list', '--all']).stdout.split('\n').filter(Boolean);
const currentFiles = run(['ls-files']).stdout.split('\n').filter(Boolean);
const currentForbidden = currentFiles.filter(isForbiddenPath);
const historicalForbidden = new Set();
const matches = new Set();
const unsafeCurlExamples = new Set();

for (const file of currentFiles.filter((path) => curlDocumentationPath.test(path))) {
  if (!existsSync(file)) continue;
  const content = readFileSync(file, 'utf8');
  if (curlBasicAuth.test(content)) unsafeCurlExamples.add(file);
}

for (const revision of revisions) {
  for (const file of trackedFiles(revision)) {
    if (isForbiddenPath(file)) historicalForbidden.add(file);
  }
  for (const pattern of patterns) {
    const result = run(['grep', '-I', '-l', '-E', pattern, revision, '--'], true);
    for (const file of result.stdout.split('\n').filter(Boolean)) {
      const separator = file.indexOf(':');
      const path = separator === -1 ? file : file.slice(separator + 1);
      if (!reviewedFixturePaths.has(path)) matches.add(file);
    }
  }
}

if (currentForbidden.length) {
  console.error(`当前 HEAD 跟踪了不应公开的文件名: ${currentForbidden.join(', ')}`);
  process.exitCode = 1;
}
if (historicalForbidden.size) {
  console.error(`Git 历史包含疑似敏感文件名: ${[...historicalForbidden].join(', ')}`);
  process.exitCode = 1;
}
if (matches.size) {
  console.error(`Git 历史中发现疑似密钥模式（值已隐藏）: ${[...matches].join(', ')}`);
  process.exitCode = 1;
}
if (unsafeCurlExamples.size) {
  console.error(
    `当前文档包含会在命令行暴露 Basic Auth 的 curl 示例: ${[...unsafeCurlExamples].join(', ')}`,
  );
  process.exitCode = 1;
}
if (!process.exitCode) {
  console.log(`开源检查通过：扫描了 ${revisions.length} 个提交；未发现受限文件名、高置信度密钥模式或 Basic Auth curl 文档示例（已排除 2 个审查过的上游测试夹具）。`);
}

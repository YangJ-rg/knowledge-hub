import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { components, platform, reference, repository, sha, version } from './public-context.mjs';

export function inspect(ref) {
  const [id, actual] = execFileSync('docker', ['image', 'inspect', '--format',
    '{{.Id}} {{.Os}}/{{.Architecture}}', ref], { encoding: 'utf8' }).trim().split(' ');
  if (!/^sha256:[0-9a-f]{64}$/.test(id) || actual !== platform) throw new Error('Unexpected local image: ' + ref);
  return id;
}

// Only allowlisted, value-redacted results leave the private scan directory.
export function writeCandidate(work, out, expected) {
  const files = {};
  const candidate = { schemaVersion: 1, repository, platform, version, images: {} };
  const lines = [
    '# Knowledge Hub ' + version + ' 本地镜像核验',
    '', '本次仅交付 Linux AMD64 前后端。未推送，未获取发布仓库摘要。id 是本机 Docker 镜像 ID，configDigest 是镜像配置摘要。跨引擎导入时两者可能不同。',
    '', '镜像由官方 Node 22 bookworm-slim 和 Nginx stable-alpine 固定摘要构建。依赖按冻结锁文件预取，编译断网。未包含 ES、IK、MinerU、模型、数据库、用户数据或运行配置。使用本地镜像时无需登录，首次取得上游基础服务、构建依赖或实际调用外部模型仍需相应网络。',
    '', '|组件|层数|检查文件数（含重复层）|SPDX 包记录|未声明许可|附加 JS 清单记录|',
    '|---|---:|---:|---:|---:|---:|',
  ];
  for (const name of components) {
    const { id, contextSha256, configDigest } = expected[name];
    const ref = reference(name);
    if (inspect(ref) !== id || !/^[a-f0-9]{64}$/.test(contextSha256)) throw new Error('Local candidate changed: ' + ref);
    const layers = JSON.parse(readFileSync(join(work, name + '.layers.json')));
    const sbom = readFileSync(join(work, name + '.spdx.json'));
    const spdx = JSON.parse(sbom);
    if (layers.configDigest !== configDigest || !spdx.packages?.length ||
        spdx.name !== 'knowledge-hub-' + name || !spdx.spdxVersion?.startsWith('SPDX-')) {
      throw new Error('Unverified scan for ' + name);
    }
    const system = spdx.packages.map(p => ({
      name: p.name, version: p.versionInfo, license: p.licenseDeclared || 'NOASSERTION', id: p.SPDXID,
    }));
    const licenses = JSON.stringify({ ref, id, configDigest, imagePackages: system,
      npmScope: name === 'frontend' ? 'build dependencies, including dev tools' : 'production installation',
      npmPackages: layers.packages }, null, 2) + '\n';
    if (/\/Users\/|\/(?:private\/)?tmp\/kh-public-|58corp|\.58\.com\b|yangjia_admin|-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----/.test(sbom.toString() + licenses)) {
      throw new Error('Review local metadata before distribution');
    }
    files[name + '.spdx.json'] = sbom;
    files[name + '.licenses.json'] = licenses;
    candidate.images[name] = { ref, id, platform, contextSha256, configDigest,
      sbomSha256: sha(sbom), licensesSha256: sha(licenses) };
    lines.push('|' + [name, layers.layers, layers.files, system.length,
      system.filter(p => p.license === 'NOASSERTION').length, layers.packages.length].join('|') + '|');
  }
  lines.push('', '## 证据与边界', '',
    '- 逐层检查文件名、配置与高置信度敏感内容模式，并核对应用目录。后端入口、生产依赖、主程序、迁移数据源、首管工具及同名公开迁移在镜像中。公开迁移仅用于新装或已按原版完成对应迁移的数据库。',
    '- 在 /app 运行 node dist/scripts/grant-platform-admin.js <已注册用户名>。需先完成迁移并确认账号归属。联调步骤与操作结果见独立安装包验收记录。',
    '- 扫描覆盖固定上游层。已核对 GnuTLS 二进制内置 PEM 标记、AWS SDK 类型示例及基础镜像空 npm 配置。未发现待处理的应用敏感内容命中。模式扫描不能证明绝无秘密，也不代替漏洞扫描。',
    '- SPDX 由 Syft 对暂存镜像归档所有层生成，JS 清单补充前端打包前依赖，两者有重叠。镜像内 /usr/share/doc/knowledge-hub/ 提供项目许可证、第三方说明和可直接收集的 JS 许可文本。',
    '- NOASSERTION、LicenseRef、无随附文本及适用源码提供义务仍需逐项审阅。清单不代表再分发授权，未完成公开发布许可审核。', '');
  files['candidate.json'] = JSON.stringify(candidate, null, 2) + '\n';
  files['AUDIT.md'] = lines.join('\n');
  files.SHA256SUMS = Object.keys(files).sort().map(path => sha(files[path]) + '  ' + path + '\n').join('');
  for (const [path, data] of Object.entries(files)) writeFileSync(join(out, path), data, { flag: 'wx', mode: 0o600 });
  return candidate;
}

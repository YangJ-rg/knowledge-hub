import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
export const repository = 'docker.io/yangjia8620/knowledge-hub';
export const version = '1.0.0-rc.1';
export const platform = 'linux/amd64';
export const components = ['frontend', 'backend'];
export const reference = name => repository + ':' + name + '-' + version;
export const sha = data => createHash('sha256').update(data).digest('hex');

// Only the public recipe uses the isolated, pre-fetched pnpm store. No proxy
// configuration, registry credentials or machine trust store enter BuildKit.
export const integrity = 'EFaLtKavtYyes2MNqQzJUWQXq+vT+rvmc58K55VyjaFJHp21pUTHatjrdXD1xLs9bGN7LLQb/c20f6gjyGSTGQ==';
function offlineRecipe(source) {
  const mount = 'RUN --mount=type=bind,from=khdeps,target=/deps,rw ';
  const install = 'pnpm install --frozen-lockfile --ignore-scripts';
  const offline = install + ' --offline --store-dir=/deps/store --package-import-method=copy';
  const result = source
    .replace('RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate',
      mount + 'mkdir -p /pnpm && tar xzf /deps/pnpm.tgz --strip-components=1 -C /pnpm && ln -s /pnpm/bin/pnpm.cjs /pnpm/pnpm')
    .replaceAll('RUN ' + install, mount + offline)
    .replace('RUN pnpm run build && CI=true pnpm prune --prod --ignore-scripts',
      mount + 'pnpm run build && rm -rf node_modules && ' + offline + ' --prod');
  if (result.split(mount).length !== 5 || result.includes('corepack prepare')) {
    throw new Error('Review updated Dockerfile before public builds');
  }
  return result;
}

const migration = 'migrations/2026092000000-GenericPlatformAdmin.ts';
const required = {
  backend: ['nest-cli.json', 'tsconfig.build.json', 'tsconfig.json', 'scripts/grant-platform-admin.ts', 'src/config/mongo-uri.ts'],
  frontend: ['vite.config.js', 'index.html', 'scripts/check-docs.mjs'],
};
const allowed = {
  backend: /^src\/(?:[\w-]+\/)*[\w.-]+\.ts$/,
  frontend: /^src\/(?:(?:[\w-]+\/)*[\w.-]+\.(?:js|vue)|styles\.css|assets\/knowledge-search\.svg|docs\/content\/[\w-]+\.md)$/,
};
const forbidden = /(?:^|\/)(?:__tests__|fixtures?|logs?|mocks?|node_modules|test|volumes|private|internal|dist)\/|[.](?:test|spec|mock|map)[.]/i;
const sensitive = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{16}|(?:gh[pousr]_|sk-)[\w-]{20,}|AKIA[A-Z0-9]{16}|:\/\/[^\s/:@]+:[^\s/@]+@|\/Users\/[A-Za-z0-9_.-]+\/|58corp|\.58\.com\b|wuba\.com\b|yangjia|(?:192\.168|10\.\d{1,3})\.\d{1,3}\.\d{1,3}\b/i;

// BuildKit sees only this disposable directory. Do not copy the original
// migration, ignored files, untracked source trees or symlinks even temporarily.
export function stage(name) {
  if (!components.includes(name)) throw new Error('Unknown component');
  const prefix = 'knowledge-hub-' + name + '/';
  const inputs = ['Dockerfile', '.dockerignore', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
    'docker/build-notices.mjs', name === 'backend' ? 'docker/backend-entrypoint.sh' : 'docker/nginx.conf',
    ...['package.json', 'pnpm-lock.yaml', ...required[name]].map(path => prefix + path)];
  const tracked = execFileSync('git', ['ls-files', '-z', '--', prefix + 'src/'], { cwd: root, encoding: 'utf8' });
  for (const file of tracked.split('\0').filter(Boolean)) {
    const path = file.slice(prefix.length);
    if (path === 'src/' + migration || required[name].includes(path) || forbidden.test(path) || !allowed[name].test(path)) continue;
    inputs.push(file);
  }
  if (name === 'backend') inputs.push(prefix + 'src/' + migration);
  const dir = mkdtempSync(join(tmpdir(), 'kh-public-'));
  const hashes = {};
  try {
    for (const path of inputs.sort()) {
      const replacement = path === prefix + 'src/' + migration;
      const source = join(root, replacement ? prefix + 'public-build/' + migration : path);
      if (realpathSync(source) !== source || !lstatSync(source).isFile()) throw new Error('Unsafe input: ' + path);
      const bytes = path === 'Dockerfile' ? Buffer.from(offlineRecipe(readFileSync(source, 'utf8'))) : readFileSync(source);
      const text = bytes.toString('utf8');
      const review = text.replace('mongodb://${encodeURIComponent(user)}:${encodeURIComponent(password)}@', 'mongodb://');
      if (bytes.includes(0) || sensitive.test(review) ||
          (replacement && (!text.includes('GenericPlatformAdmin2026092000000') || /\b[a-f0-9]{32,}\b/i.test(text)))) {
        throw new Error('Review blocked public input: ' + path);
      }
      hashes[path] = sha(bytes);
      const target = join(dir, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: 'wx', mode: 0o644 });
    }
    return { dir, contextSha256: sha(JSON.stringify(hashes)) };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

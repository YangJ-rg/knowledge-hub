#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repository = 'yangjia8620/knowledge-hub-backend';
const account = 'yangjia8620';
const components = {
  backend: { key: 'KNOWLEDGE_HUB_BACKEND_IMAGE', target: 'backend', context: root },
  frontend: { key: 'KNOWLEDGE_HUB_FRONTEND_IMAGE', target: 'frontend', context: root },
  mineru: { key: 'KNOWLEDGE_HUB_MINERU_IMAGE', context: join(root, 'knowledge-hub-backend/mineru') },
  elasticsearch: {
    key: 'KNOWLEDGE_HUB_ELASTICSEARCH_IMAGE',
    context: join(root, 'knowledge-hub-backend/elasticsearch'),
  },
};

function command(program, args, options = {}) {
  const result = spawnSync(program, args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    stdio: options.capture ? 'pipe' : 'inherit',
    input: options.input,
    env: options.env || process.env,
  });
  if (result.error) throw new Error(`${program}: ${result.error.message}`);
  if (result.status !== 0 && !options.allowFailure) {
    throw new Error(`${program} ${args.join(' ')} failed (exit ${result.status}).`);
  }
  return result;
}

export function selectComponents(paths) {
  const selected = new Set();
  for (const path of paths) {
    if (path.startsWith('knowledge-hub-backend/mineru/')) selected.add('mineru');
    else if (path.startsWith('knowledge-hub-backend/elasticsearch/')) selected.add('elasticsearch');
    else if (path.startsWith('knowledge-hub-backend/')) selected.add('backend');
    else if (path.startsWith('knowledge-hub-frontend/')) selected.add('frontend');
    else if (path === 'Dockerfile' || path === '.dockerignore') {
      selected.add('backend');
      selected.add('frontend');
    } else if (path === 'docker/backend-entrypoint.sh') selected.add('backend');
    else if (path === 'docker/nginx.conf') selected.add('frontend');
  }
  return Object.keys(components).filter((name) => selected.has(name));
}

function changedPaths() {
  const tracked = command('git', ['diff', '--name-only', '-z', 'HEAD'], { capture: true }).stdout;
  const untracked = command('git', ['ls-files', '--others', '--exclude-standard', '-z'], { capture: true }).stdout;
  return [...new Set(`${tracked}${untracked}`.split('\0').filter(Boolean))];
}

function optionsFromArgs(args) {
  const options = { plan: false, explicit: false, version: null, selected: [] };
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--') continue;
    if (argument === '--plan') options.plan = true;
    else if (argument === '--components') {
      const value = args[++index];
      if (!value) throw new Error('Missing value for --components.');
      options.selected = value === 'all' ? Object.keys(components) : value.split(',');
      if (options.selected.some((name) => !components[name])) {
        throw new Error(`Invalid components: ${value}. Use backend,frontend,mineru,elasticsearch or all.`);
      }
      options.selected = [...new Set(options.selected)];
      options.explicit = true;
    } else if (argument === '--version') {
      options.version = args[++index];
      if (!options.version || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(options.version)) {
        throw new Error('Invalid --version: use letters, digits, dots, hyphens or underscores.');
      }
    } else throw new Error(`Unknown option: ${argument}`);
  }
  if (!options.explicit) options.selected = selectComponents(changedPaths());
  return options;
}

function timestampVersion() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).map(({ type, value }) => [type, value]),
  );
  return `${parts.year}.${parts.month}.${parts.day}-${parts.hour}${parts.minute}${parts.second}-${randomBytes(2).toString('hex')}`;
}

function tag(name, version) {
  const prefix = name === 'elasticsearch' ? 'elasticsearch-8.17.0-ik' : name;
  return `${repository}:${prefix}-${version}`;
}

export function replaceImageValues(source, updates) {
  let result = source;
  for (const [key, image] of Object.entries(updates)) {
    const pattern = new RegExp(`^${key}=.*$`, 'gm');
    const matches = result.match(pattern);
    if (matches?.length !== 1) throw new Error(`Expected exactly one ${key} entry.`);
    result = result.replace(pattern, `${key}=${image}`);
  }
  return result;
}

function imageValue(source, key) {
  const match = source.match(new RegExp(`^${key}=(.+)$`, 'm'));
  if (!match) throw new Error(`Missing ${key} in .env.example.`);
  return match[1];
}

function checkBuildContext() {
  for (const path of ['Dockerfile', 'docker-compose.yml', 'knowledge-hub-backend', 'knowledge-hub-frontend']) {
    if (!existsSync(join(root, path))) throw new Error(`Missing project file: ${path}`);
  }
  const ignored = readFileSync(join(root, '.dockerignore'), 'utf8').split(/\r?\n/);
  for (const pattern of ['.git', '**/.env', '**/.env.*', '**/node_modules', '**/dist', '**/volumes', '/volumes']) {
    if (!ignored.includes(pattern)) throw new Error(`.dockerignore must exclude ${pattern} before publishing.`);
  }
}

function dockerUsername() {
  const config = JSON.parse(readFileSync(join(process.env.DOCKER_CONFIG || join(homedir(), '.docker'), 'config.json'), 'utf8'));
  for (const server of ['https://index.docker.io/v1/', 'https://index.docker.io/v1', 'registry-1.docker.io']) {
    const helper = config.credHelpers?.[server] || config.credsStore;
    if (helper) {
      const result = command(`docker-credential-${helper}`, ['get'], {
        input: `${server}\n`, capture: true, allowFailure: true,
      });
      if (result.status === 0) return JSON.parse(result.stdout).Username;
    }
    const auth = config.auths?.[server]?.auth;
    if (auth) return Buffer.from(auth, 'base64').toString('utf8').split(':', 1)[0];
  }
  throw new Error(`Docker Hub is not logged in. Run docker login --username ${account}.`);
}

function inspect(image) {
  return command('docker', ['buildx', 'imagetools', 'inspect', image], { capture: true, allowFailure: true });
}

function digest(image) {
  const result = inspect(image);
  if (result.status !== 0) throw new Error(`Cannot verify remote image ${image}: ${result.stderr.trim()}`);
  const match = result.stdout.match(/^Digest:\s+(sha256:[a-f0-9]{64})/m);
  if (!match) throw new Error(`Cannot read remote digest for ${image}.`);
  return match[1];
}

async function verifyPrivate(knownImage) {
  const response = await fetch(`https://hub.docker.com/v2/repositories/${repository}/`, {
    signal: AbortSignal.timeout(15000),
  });
  if (response.status !== 404) {
    throw new Error(`Cannot confirm ${repository} is private (anonymous HTTP ${response.status}).`);
  }
  digest(knownImage);
}

function tagAvailable(image) {
  const result = inspect(image);
  if (result.status === 0) return false;
  if (/\bnot found\b|manifest unknown/i.test(result.stderr)) return true;
  throw new Error(`Cannot confirm whether ${image} exists: ${result.stderr.trim()}`);
}

function preflightConfig(selected) {
  const example = readFileSync(join(root, '.env.example'), 'utf8');
  const local = readFileSync(join(root, '.env'), 'utf8');
  for (const name of selected) {
    const key = components[name].key;
    replaceImageValues(example, { [key]: 'test' });
    replaceImageValues(local, { [key]: 'test' });
  }
  return { example, local };
}

function runChecks(selected) {
  if (selected.includes('backend')) {
    command('pnpm', ['--dir', join(root, 'knowledge-hub-backend'), 'run', 'build']);
    command('pnpm', ['--dir', join(root, 'knowledge-hub-backend'), 'exec', 'jest', 'src/config/env.validation.spec.ts', '--runInBand']);
  }
  if (selected.includes('frontend')) command('pnpm', ['--dir', join(root, 'knowledge-hub-frontend'), 'run', 'build']);
}

function verifySpecialized(name, image, platform) {
  const build = ['buildx', 'build', '--platform', platform, '--load', '--tag', image, components[name].context];
  command('docker', build);
  if (name === 'mineru') {
    command('docker', ['run', '--rm', '--platform', platform, '--entrypoint', 'mineru-api', image, '--help']);
    command('docker', ['run', '--rm', '--platform', platform, '--entrypoint', 'python', image, '-c', 'import mineru']);
  } else {
    const result = command('docker', [
      'run', '--rm', '--platform', platform, '--entrypoint',
      '/usr/share/elasticsearch/bin/elasticsearch-plugin', image, 'list',
    ], { capture: true });
    if (!result.stdout.includes('analysis-ik')) throw new Error(`${image} does not contain analysis-ik.`);
  }
}

function saveConfiguration(selected, version, previous) {
  const updates = Object.fromEntries(selected.map((name) => [components[name].key, tag(name, version)]));
  const example = replaceImageValues(previous.example, updates);
  const local = replaceImageValues(previous.local, updates);
  const readmePath = join(root, 'README.md');
  let readme = readFileSync(readmePath, 'utf8');
  for (const name of selected) {
    const oldImage = imageValue(previous.example, components[name].key);
    readme = readme.replaceAll(oldImage, tag(name, version));
  }
  writeFileSync(join(root, '.env'), local);
  writeFileSync(join(root, '.env.example'), example);
  writeFileSync(readmePath, readme);
}

async function main() {
  checkBuildContext();
  const options = optionsFromArgs(process.argv.slice(2));
  console.log(`Components: ${options.selected.join(', ') || '(none)'}`);
  if (options.plan) return;
  if (!options.selected.length) {
    throw new Error('No image changes found. For committed changes, pass --components backend,frontend (or an explicit list).');
  }

  const previous = preflightConfig(options.selected);
  const knownImage = imageValue(previous.example, components.backend.key);
  if (!knownImage.startsWith(`${repository}:`)) throw new Error('The known private backend image is not configured in .env.example.');
  const platforms = (process.env.DOCKER_PLATFORMS || 'linux/amd64').split(',');
  if (platforms.some((platform) => !/^linux\/[a-z0-9]+(?:\/[a-z0-9]+)?$/.test(platform))) {
    throw new Error('Invalid DOCKER_PLATFORMS value.');
  }
  command('docker', ['info'], { capture: true });
  command('docker', ['buildx', 'version'], { capture: true });
  if (dockerUsername() !== account) throw new Error(`Docker Hub must be logged in as ${account}.`);
  await verifyPrivate(knownImage);

  let version = options.version || timestampVersion();
  for (let attempt = 0; attempt < 5; attempt++) {
    const collisions = options.selected.filter((name) => !tagAvailable(tag(name, version)));
    if (!collisions.length) break;
    if (options.version || attempt === 4) throw new Error(`Remote tag already exists: ${collisions.map((name) => tag(name, version)).join(', ')}`);
    version = timestampVersion();
  }
  const updates = Object.fromEntries(options.selected.map((name) => [components[name].key, tag(name, version)]));
  command('git', ['diff', '--check']);
  command('docker', ['compose', 'config', '--quiet'], { env: { ...process.env, ...updates } });
  console.log(`Version: ${version}; platforms: ${platforms.join(', ')}`);
  runChecks(options.selected);

  const published = [];
  try {
    for (const name of options.selected) {
      const image = tag(name, version);
      if (name === 'mineru' || name === 'elasticsearch') verifySpecialized(name, image, platforms[0]);
      console.log(`Publishing ${image}`);
      const args = ['buildx', 'build', '--platform', platforms.join(',')];
      if (components[name].target) args.push('--target', components[name].target);
      command('docker', [...args, '--tag', image, '--push', components[name].context]);
      published.push({ image, digest: 'not yet verified' });
      published[published.length - 1].digest = digest(image);
    }
    await verifyPrivate(knownImage);
    saveConfiguration(options.selected, version, previous);
    command('docker', ['compose', 'config', '--quiet']);
    command('git', ['diff', '--check']);
    for (const { image, digest: value } of published) {
      if (digest(image) !== value) throw new Error(`Remote digest changed for ${image}.`);
    }
  } catch (error) {
    if (published.length) {
      console.error('Published before failure (check configuration before deploying):');
      for (const { image, digest: value } of published) console.error(`  ${image} ${value}`);
    }
    throw error;
  }
  console.log('Release complete:');
  for (const { image, digest: value } of published) console.log(`  ${image} ${value}`);
  console.log('Server: docker login --username yangjia8620 && docker compose pull && docker compose up -d --no-build');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Release stopped: ${error.message}`);
    process.exitCode = 1;
  });
}

#!/usr/bin/env node
// Single-platform local candidates only. No registry client or publish mode.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { components, integrity, platform, reference, repository, root, sha, stage, version } from './public-context.mjs';
import { inspect, writeCandidate } from './public-artifacts.mjs';

// Immutable RC inputs: authorizing a new source snapshot requires updating
// these two hashes and the version in public-context.mjs after review.
const approved = {
  backend: 'ae148c8a40fbf0799c8d732705318170cd4dd714793736ebb1dd942e5f0dc1ed',
  frontend: '3c2cb0e1d45eb0db7ffea4722e4e425db956dade3aa3cd4b2ecf9aa77e882cef',
};
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const run = (exe, args, options = {}) => execFileSync(exe, args, { stdio: 'inherit', ...options });
const ensure = (condition, message) => { if (!condition) throw new Error(message); };

function refuseExisting(name) {
  const ref = reference(name);
  const ids = execFileSync('docker', ['image', 'ls', '--quiet', '--filter',
    'reference=' + ref.replace(/^docker\.io\//, '')], { encoding: 'utf8' });
  ensure(!ids.trim(), 'Refusing to replace local tag ' + ref);
}

function verify(out) {
  const data = json(join(out, 'candidate.json'));
  ensure(data.schemaVersion === 1 && data.repository === repository && data.platform === platform &&
    data.version === version && Object.keys(data.images).sort().join(',') === 'backend,frontend', 'Unexpected candidate');
  const paths = ['AUDIT.md', 'candidate.json'];
  for (const name of components) {
    const { ref, id, platform: arch, configDigest, licensesSha256, sbomSha256, contextSha256 } = data.images[name];
    ensure(ref === reference(name) && arch === platform && approved[name] === contextSha256, 'Unexpected ' + name);
    const actual = inspect(ref);
    ensure(actual === id || actual === configDigest, 'Different local image for ' + name);
    const licenses = name + '.licenses.json';
    const sbom = name + '.spdx.json';
    ensure(sha(readFileSync(join(out, licenses))) === licensesSha256 &&
      sha(readFileSync(join(out, sbom))) === sbomSha256, 'Scan hash mismatch for ' + name);
    const inventory = json(join(out, licenses));
    ensure(inventory.ref === ref && inventory.id === id && inventory.configDigest === configDigest &&
      inventory.imagePackages.length && inventory.npmPackages.length, 'Unexpected license inventory');
    paths.push(licenses, sbom);
  }
  const checks = paths.sort().map(p => sha(readFileSync(join(out, p))) + '  ' + p + '\n').join('');
  ensure(checks === readFileSync(join(out, 'SHA256SUMS'), 'utf8'), 'Invalid checksum manifest');
  console.log('Local tags, platform, candidate and six file checksums verified.');
}

function toolchain(work) {
  const env = { PATH: process.env.PATH, HOME: work, SYFT_CHECK_FOR_APP_UPDATE: 'false' };
  run('syft', ['version'], { cwd: work, env });
  run('python3', ['--version']);
  const pin = join(work, 'pnpm.tgz');
  run('curl', ['-qfsS', '--retry', '2', '--max-time', '120', '-o', pin,
    'https://registry.npmjs.org/pnpm/-/pnpm-10.33.0.tgz']);
  ensure(createHash('sha512').update(readFileSync(pin)).digest('base64') === integrity, 'pnpm integrity check failed');
  run('tar', ['-xzf', pin, '-C', work]);
  return env;
}

function build(name, context, work, env) {
  const input = join(work, name, 'input');
  const cache = join(work, name, 'cache');
  mkdirSync(input, { recursive: true });
  mkdirSync(cache);
  for (const file of ['package.json', 'pnpm-lock.yaml']) {
    const bytes = readFileSync(join(context.dir, 'knowledge-hub-' + name, file));
    writeFileSync(join(input, file), bytes);
  }
  writeFileSync(join(cache, 'pnpm.tgz'), readFileSync(join(work, 'pnpm.tgz')));
  writeFileSync(join(input, 'pnpm-workspace.yaml'), 'supportedArchitectures:\n  os: [linux]\n  cpu: [x64]\n  libc: [glibc]\n');
  run(process.execPath, ['--use-system-ca', join(work, 'package/bin/pnpm.cjs'), 'install',
    '--ignore-scripts', '--frozen-lockfile', '--store-dir', join(cache, 'store')], {
    cwd: input, env: { ...env, npm_config_registry: 'https://registry.npmjs.org/' },
  });
  const metadata = join(work, name + '.build.json');
  run('docker', ['buildx', 'build', '--platform', platform, '--target', name, '--network=none',
    '--build-context', 'khdeps=' + cache, '--provenance=false', '--load', '--metadata-file', metadata, context.dir]);
  const result = json(metadata);
  const configDigest = result['containerimage.config.digest'];
  const manifest = result['containerimage.digest'];
  ensure([configDigest, manifest].every(d => /^sha256:[0-9a-f]{64}$/.test(d)), 'Missing build metadata');
  // Containerd identifies local images by manifest, older engines by config.
  const byManifest = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', manifest]);
  const id = inspect(byManifest.status === 0 ? manifest : configDigest);
  ensure(id === manifest || id === configDigest, 'Unexpected loaded ID');
  const file = join(work, name + '.tar');
  run('docker', ['image', 'save', '-o', file, id]);
  const layers = execFileSync('python3', [join(root, 'scripts/public-layers.py'), file, name], { maxBuffer: 8 << 20 });
  ensure(JSON.parse(layers).configDigest === configDigest, 'Archive does not match build');
  writeFileSync(join(work, name + '.layers.json'), layers);
  run('syft', ['scan', 'docker-archive:' + name + '.tar', '-q', '--source-name', 'knowledge-hub-' + name,
    '--source-version', version, '--scope', 'all-layers', '-o', 'spdx-json=' + name + '.spdx.json'], { cwd: work, env });
  rmSync(file);
  return { id, configDigest, contextSha256: context.contextSha256 };
}

function main() {
  const args = process.argv.slice(2);
  if (args[1] === '--') args.splice(1, 1);
  const [mode, key, path] = args;
  ensure(['build', 'verify'].includes(mode) && key === '--out' && path && args.length === 3,
    'Usage: node scripts/public-local.mjs build|verify --out <directory>');
  const out = resolve(path);
  if (mode === 'verify') return verify(out);
  ensure(!out.startsWith(root + sep) && out !== root, 'Use a directory outside the checkout');
  mkdirSync(out, { recursive: true, mode: 0o700 });
  ensure(!realpathSync(out).startsWith(root + sep) && !readdirSync(out).length, 'Use a new empty directory');
  components.forEach(refuseExisting);
  const work = mkdtempSync(join(tmpdir(), 'kh-local-scan-'));
  const contexts = {};
  const expected = {};
  try {
    for (const name of components) {
      const context = contexts[name] = stage(name);
      ensure(context.contextSha256 === approved[name], 'Review changed input before building ' + name);
    }
    const env = toolchain(work);
    for (const name of components) expected[name] = build(name, contexts[name], work, env);
    components.forEach(refuseExisting);
    for (const name of components) {
      refuseExisting(name);
      run('docker', ['image', 'tag', expected[name].id, reference(name)]);
      console.log(reference(name), expected[name].id);
    }
    writeCandidate(work, out, expected);
    verify(out);
  } finally {
    for (const { dir } of Object.values(contexts)) rmSync(dir, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

try { main(); } catch (error) {
  console.error('Stopped local operation:', error.message);
  process.exitCode = 1;
}

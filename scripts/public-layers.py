"""Inspect docker save archives without extracting paths or running images."""
import hashlib
import json
import re
import sys
import tarfile
from pathlib import PurePosixPath

archive, component = sys.argv[1:]
required = {
    'backend': {'app/dist/src/main.js', 'app/dist/src/config/typeorm-data-source.js',
                'app/dist/scripts/grant-platform-admin.js', 'usr/local/bin/knowledge-hub-entrypoint',
                'app/dist/src/config/mongo-uri.js',
                'app/dist/src/migrations/2026092000000-GenericPlatformAdmin.js'},
    'frontend': {'usr/share/nginx/html/index.html', 'etc/nginx/conf.d/default.conf'},
}[component] | {'usr/share/doc/knowledge-hub/' + n for n in ('LICENSE', 'THIRD_PARTY_NOTICES.md', 'packages.json')}
forbidden = re.compile(r'(^|/)(\.env(\..*)?|\.git|\.npmrc|\.ssh|id_rsa|\.aws|volumes|public-build|\.knowledge-hub-runtime|.*\.(pem|key|p12|pfx|log|sqlite|dump))$', re.I)
sensitive = re.compile(rb'-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{20}|\bgh[pousr]_[a-zA-Z0-9]{24,}\b|\bAKIA[A-Z0-9]{16}\b|\bsk-[a-zA-Z0-9]{24,}\b|58corp|\.58\.com\b|wuba\.com\b|yangjia')
seen = set()
entry_hash = None
blocked = set()
notices = []
files = 0
# Exact upstream artifacts from the pinned Debian layer and frozen lock.
# GnuTLS ships built-in test material, AWS's type docs use example IDs.
reviewed = {
    'usr/lib/x86_64-linux-gnu/libgnutls.so.30.34.3': '779b25d20249988bea2c1aa6bbeb218f5ae7ea8a9d30ce4f54ea37372965cc4b',
}
aws = 'app/node_modules/.pnpm/@aws-sdk+nested-clients@3.997.33/node_modules/@aws-sdk/nested-clients/dist-types/submodules/sts/commands/'
reviewed[aws + 'AssumeRoleCommand.d.ts'] = '85d68f3dbf85b1bb5c6070799c79112252c457189eff62b83c85649e36c6406a'
reviewed[aws + 'AssumeRoleWithWebIdentityCommand.d.ts'] = 'a5dc443adbff96a09d32f4829f694bebee4194cf30949aaf63a1cc1d977334f2'

def digest(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()

with tarfile.open(archive) as outer:
    manifest, = json.load(outer.extractfile('manifest.json'))
    config_bytes = outer.extractfile(manifest['Config']).read()
    config = json.loads(config_bytes)
    if sensitive.search(config_bytes) or (config['os'], config['architecture']) != ('linux', 'amd64'):
        raise ValueError('Unexpected image configuration')
    if any(re.search(r'(?:TOKEN|PASSWORD|SECRET|API_KEY)=.', v, re.I) for v in config['config'].get('Env', [])):
        raise ValueError('Unexpected secret environment variable')
    if component == 'backend' and (config['config']['WorkingDir'] != '/app' or
            config['config']['User'] != 'knowledgehub' or config['config']['Cmd'] != ['node', 'dist/src/main.js']):
        raise ValueError('Backend runtime contract changed')
    for layer in manifest['Layers']:
        with tarfile.open(fileobj=outer.extractfile(layer), mode='r|*') as inner:
            for item in inner:
                path = str(PurePosixPath(item.name))
                app = path.startswith(('app/', 'usr/share/nginx/html/', 'usr/share/doc/knowledge-hub/'))
                if path.startswith('/') or '..' in PurePosixPath(path).parts:
                    raise ValueError('Unsafe layer path')
                if path.startswith(('app/dist/', 'usr/share/nginx/html/')) and path.endswith(('.map', '.spec.js', '.test.js')):
                    blocked.add(path)
                if path.startswith(('app/src/', 'app/scripts/', 'app/public-build/', 'workspace/')):
                    blocked.add(path)
                if path == 'usr/local/lib/node_modules/npm/.npmrc' and item.isfile() and item.size == 0:
                    continue
                if forbidden.search(path) and (app or not path.startswith(('etc/ssl/', 'etc/ssl1.1/', 'usr/share/ca-certificates/', 'var/log/'))):
                    blocked.add(path)
                if not item.isfile():
                    continue
                files += 1
                stream = inner.extractfile(item)
                if path in reviewed:
                    if hashlib.sha256(stream.read()).hexdigest() != reviewed[path]:
                        blocked.add(path)
                    continue
                if path in required:
                    data = stream.read()
                    if path == 'usr/local/bin/knowledge-hub-entrypoint':
                        if entry_hash and entry_hash != digest(data):
                            blocked.add(path)
                        entry_hash = digest(data)
                    elif path in seen and path not in ('usr/share/nginx/html/index.html', 'etc/nginx/conf.d/default.conf'):
                        blocked.add(path)
                    if not data or sensitive.search(data):
                        blocked.add(path)
                    if path.endswith('GenericPlatformAdmin.js') and (b'pg_current_xact_id' not in data or
                            b'Cannot verify a fresh installation' not in data or re.search(rb'\b[a-fA-F0-9]{32,}\b', data)):
                        blocked.add(path)
                    if path.endswith('/packages.json'):
                        notices = json.loads(data)
                    seen.add(path)
                    continue
                tail = b''
                while True:
                    block = stream.read(1024 * 1024)
                    if not block:
                        break
                    data = tail + block
                    if (sensitive.search(data) or
                            (app and not path.startswith('app/node_modules/') and b'/Users/' in data)):
                        blocked.add(path)
                    tail = block[-512:]
if blocked or required - seen or not notices:
    raise SystemExit('Inspect flagged paths (values suppressed): ' + ', '.join(sorted(blocked | (required - seen))[:25]))
print(json.dumps(dict(configDigest=digest(config_bytes), files=files, layers=len(manifest['Layers']),
                      required=sorted(seen), packages=[dict(name=p['name'], version=p['version'],
                      license=p['license'], notices=sorted(p['notices'])) for p in notices])))

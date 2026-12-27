// Keep JS package attribution beside the runtime, outside nginx's web root.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const entries = [];
for (const entry of readdirSync('node_modules/.pnpm').sort()) {
  const directory = join('node_modules/.pnpm', entry, 'node_modules');
  if (!existsSync(directory)) continue;
  function collect(path) {
    for (const dir of readdirSync(path, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.name.startsWith('.')) continue;
      const folder = join(path, dir.name);
      if (dir.name.startsWith('@')) {
        collect(folder);
        continue;
      }
      if (!existsSync(join(folder, 'package.json'))) continue;
      const { name, version, license } = JSON.parse(readFileSync(join(folder, 'package.json')));
      const notices = {};
      for (const file of readdirSync(folder, { withFileTypes: true })) {
        if (file.isFile() && /^(license|licence|notice|copying|copyright)([.-].*)?$/i.test(file.name)) {
          notices[file.name] = readFileSync(join(folder, file.name), 'utf8');
        }
      }
      entries.push({ name, version, license: license || 'NOASSERTION', notices });
    }
  }
  collect(directory);
}
if (!entries.length) throw new Error('No pnpm packages found');
writeFileSync('/packages.json', JSON.stringify(entries));

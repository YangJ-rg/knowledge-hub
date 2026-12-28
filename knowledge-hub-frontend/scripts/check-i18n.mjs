import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
import { babelParse, parse } from 'vue/compiler-sfc';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = resolve(root, 'src');
const directory = resolve(source, 'i18n/messages');
const dictionary = new Map();
const diagnostics = [];
const review = [];
const han = /\p{Script=Han}/u;
const keyPattern = /^[a-zA-Z][\w-]*(?:\.[\w-]+)+$/;
const placeholders = (s) => Array.from(s.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
const nameOf = (node) => node?.name ?? node?.value;
const literal = (node) => {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked;
};
const location = (file, node, offset = 0) =>
  relative(root, file) + ':' + (offset + (node.loc?.start.line ?? 1));
let calls = 0;
let dynamic = 0;
let fileCount = 0;

function fields(object, file) {
  const values = new Map();
  if (object?.type !== 'ObjectExpression') {
    diagnostics.push(relative(root, file) + ': expected a plain dictionary object');
    return values;
  }
  for (const prop of object.properties) {
    const key = nameOf(prop.key);
    if (prop.type !== 'ObjectProperty' || prop.computed || !key) {
      diagnostics.push(location(file, prop) + ': expected a static property');
      continue;
    }
    if (values.has(key)) diagnostics.push(location(file, prop) + ': duplicate property ' + key);
    values.set(key, prop.value);
  }
  return values;
}

async function readDictionary(file) {
  // Parse source before JavaScript can overwrite duplicate keys.
  const ast = babelParse(await readFile(file, 'utf8'), { sourceType: 'module' });
  const declaration = ast.program.body.find((node) => node.type === 'ExportDefaultDeclaration');
  const entries = fields(declaration?.declaration, file);
  for (const [key, value] of entries) {
    const where = location(file, value) + ' ' + key;
    if (!keyPattern.test(key)) diagnostics.push(where + ': invalid key format');
    if (dictionary.has(key)) diagnostics.push(where + ': already defined at ' + dictionary.get(key).where);
    const pair = fields(value, file);
    const zh = literal(pair.get('zh'));
    const en = literal(pair.get('en'));
    if (!zh?.trim() || !en?.trim()) diagnostics.push(where + ': missing or blank zh/en text');
    const names = placeholders(zh ?? '');
    if (names.join() !== placeholders(en ?? '').join()) diagnostics.push(where + ': zh/en placeholders differ');
    if (key !== 'core.switch' && key !== 'core.shortSwitch' && han.test(en)) {
      review.push(where + ': Chinese in English text');
    }
    dictionary.set(key, { names, where });
  }
  console.log(relative(root, file), entries.size, 'keys');
}

// Inspect literal calls in both JavaScript and Vue template expressions.
function visit(node, file, offset) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'CallExpression' && ['t', '$t'].includes(nameOf(node.callee))) {
    const [first, args] = node.arguments;
    const key = literal(first);
    if (key == null) {
      dynamic++;
    } else {
      calls++;
      const entry = dictionary.get(key);
      const where = location(file, node, offset);
      if (!entry) diagnostics.push(where + ': missing key ' + key);
      else if (!args || (args.type === 'ObjectExpression' && args.properties.every(
        (p) => p.type === 'ObjectProperty' && !p.computed,
      ))) {
        const supplied = new Set(args?.properties.map((p) => nameOf(p.key)));
        for (const name of new Set(entry.names)) {
          if (!supplied.has(name)) diagnostics.push(where + ': ' + key + ' needs {' + name + '}');
        }
      }
    }
  }
  if (node.type === 'StringLiteral' || node.type === 'TemplateElement') {
    const text = node.type === 'TemplateElement' ? node.value.cooked : node.value;
    if (han.test(text)) review.push(location(file, node, offset) + ' ' + text.trim().slice(0, 80));
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) visit(item, file, offset);
    } else if (child?.type) visit(child, file, offset);
  }
}

function inspectScript(code, file, line) {
  visit(babelParse(code, { sourceType: 'module' }).program, file, line - 1);
}

function inspectExpression(expression, file) {
  if (!expression || expression.isStatic) return;
  const { content, loc } = expression;
  if (!/\b(?:t|\$t)\s*\(/.test(content) && !han.test(content)) return;
  try {
    inspectScript('(' + content + ')', file, loc.start.line);
  } catch {
    try {
      inspectScript(content, file, loc.start.line);
    } catch {
      review.push(location(file, expression) + ': review template expression');
    }
  }
}

function inspectTemplate(node, file) {
  // Vue compiler AST node types for text, interpolation, attributes and directives.
  if (node.type === 2 && han.test(node.content)) {
    diagnostics.push(location(file, node) + ': untranslated text ' + node.content.trim().slice(0, 80));
  }
  if (node.type === 5) inspectExpression(node.content, file);
  for (const prop of node.props ?? []) {
    if (prop.type === 6 && han.test(prop.value?.content)) {
      diagnostics.push(location(file, prop) + ': untranslated attribute ' + prop.name);
    } else if (prop.type === 7) inspectExpression(prop.exp, file);
  }
  for (const child of node.children ?? []) inspectTemplate(child, file);
}

async function inspectDirectory(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = resolve(dir, entry.name);
    if (file === directory) continue;
    if (entry.isDirectory()) {
      await inspectDirectory(file);
      continue;
    }
    if (!/\.(vue|js|css)$/.test(file) || /\.(test|spec)\.js$/.test(file)) continue;
    fileCount++;
    const code = await readFile(file, 'utf8');
    if (file.endsWith('.vue')) {
      const { descriptor, errors } = parse(code, { filename: file });
      for (const error of errors) diagnostics.push(relative(root, file) + ': ' + error);
      for (const block of [descriptor.script, descriptor.scriptSetup]) {
        if (block) inspectScript(block.content, file, block.loc.start.line);
      }
      if (descriptor.template?.ast) inspectTemplate(descriptor.template.ast, file);
      for (const style of descriptor.styles) inspectCss(style.content, file, style.loc.start.line);
    } else if (file.endsWith('.css')) inspectCss(code, file, 1);
    else inspectScript(code, file, 1);
  }
}

function inspectCss(code, file, line) {
  code.split('\n').forEach((text, index) => {
    if (/\bcontent\s*:/.test(text) && han.test(text)) {
      review.push(relative(root, file) + ':' + (line + index) + ' ' + text.trim().slice(0, 80));
    }
  });
}

for (const name of (await readdir(directory)).filter((name) => name.endsWith('.js')).sort()) {
  await readDictionary(resolve(directory, name));
}
if (!dictionary.size) diagnostics.push('No translation keys found');
await inspectDirectory(source);
console.log(fileCount, 'source files,', dictionary.size, 'keys,', calls, 'literal calls,', dynamic, 'dynamic calls');
console.log('Chinese candidates for manual review (includes API constants and documentation data):', review.length);
for (const line of review) console.log('  review', line);
for (const error of diagnostics) console.error('  error', error);
console.log(diagnostics.length, 'errors');
if (diagnostics.length) process.exitCode = 1;

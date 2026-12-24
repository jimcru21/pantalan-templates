import { lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs, TextDecoder } from 'node:util';
import Ajv from 'ajv/dist/2020.js';
import { SaxesParser } from 'saxes';
import { parseDocument } from 'yaml';

const licenses = new Set(JSON.parse(readFileSync(new URL(import.meta.resolve('spdx-license-ids')), 'utf8')));

const schema = JSON.parse(readFileSync(new URL('../schema/template-v1.schema.json', import.meta.url), 'utf8'));
const validate = new Ajv().compile(schema);
const slugPattern = new RegExp(schema.$defs.slug.pattern, 'u');
const utf8 = new TextDecoder('utf-8', { fatal: true });
const forbiddenFields = new Set([
  'capabilities', 'command', 'dockerSocket', 'entrypoint', 'env', 'environment',
  'exec', 'hooks', 'hostMounts', 'mounts', 'password', 'privileged', 'secrets', 'token',
]);
const svgNamespace = 'http://www.w3.org/2000/svg';
const svgShapes = new Set('path rect circle ellipse line polyline polygon'.split(' '));
const svgElements = new Set('svg g title desc defs linearGradient radialGradient stop clipPath'.split(' '));
const svgAttributes = new Set((
  'id version viewBox width height x y x1 y1 x2 y2 cx cy r rx ry fx fy fr d points transform ' +
  'preserveAspectRatio fill fill-rule fill-opacity stroke stroke-opacity stroke-width stroke-linecap ' +
  'stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity clip-path clip-rule ' +
  'clipPathUnits gradientUnits gradientTransform spreadMethod offset stop-color stop-opacity'
).split(' '));
const paint = /^(?:[a-z]+|#[\da-f]{3,8}|(?:rgba?|hsla?)\([\d.,%+/\s-]+\)|url\(#[\w.-]+\))$/iu;

function readText(directory, file, field) {
  const path = join(directory, file);
  try {
    if (lstatSync(path).isFile()) return utf8.decode(readFileSync(path));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${field}: missing ${file}`);
  }
  throw new Error(`${field}: expected a readable UTF-8 file (${file})`);
}

function readDefinition(directory) {
  const yaml = readText(directory, 'template.yaml', 'definition');
  const document = parseDocument(yaml, { version: '1.2' });
  if (document.errors.length || document.warnings.length) {
    const [diagnostic] = [...document.errors, ...document.warnings];
    const position = diagnostic.linePos?.[0];
    const location = position ? ` at line ${position.line}, column ${position.col}` : '';
    throw new Error(`definition: invalid YAML${location} (${diagnostic.code})`);
  }
  try {
    return document.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Error('definition: YAML aliases are not supported');
  }
}

function readIcon(directory, file) {
  const svg = readText(directory, file, 'icon.file');
  const parser = new SaxesParser({ xmlns: true });
  let root = true;
  let hasShape = false;
  function invalid() {
    throw new Error('icon.file: expected a static, self-contained SVG with no scripts, styles or external references');
  }
  parser.on('error', invalid);
  parser.on('doctype', invalid);
  parser.on('processinginstruction', invalid);
  parser.on('opentag', (tag) => {
    const shape = svgShapes.has(tag.local);
    if (tag.uri !== svgNamespace || (root && tag.local !== 'svg') || (!shape && !svgElements.has(tag.local))) invalid();
    root = false;
    hasShape ||= shape;
    for (const { name, uri, value } of Object.values(tag.attributes)) {
      if (name === 'xmlns' && value === svgNamespace) continue;
      if (uri || !svgAttributes.has(name)) invalid();
      if (['fill', 'stroke', 'stop-color', 'clip-path'].includes(name) && !paint.test(value.trim())) invalid();
    }
  });
  parser.write(svg).close();
  if (!hasShape) invalid();
  return svg;
}

function validateDefinition(definition) {
  if (!validate(definition)) {
    const { instancePath, keyword, params, message } = validate.errors[0];
    const fields = instancePath.split('/').slice(1);
    let detail = message;
    if (keyword === 'required') {
      fields.push(params.missingProperty);
      detail = 'required field';
    } else if (keyword === 'additionalProperties') {
      // Unrecognized keys and values may contain credentials. Never echo them.
      if (forbiddenFields.has(params.additionalProperty)) fields.push(params.additionalProperty);
      detail = 'field or capability is not supported';
    } else if (instancePath === '/schemaVersion') {
      detail = 'expected supported schema version 1';
    } else if (instancePath === '/apps/0/image') {
      detail = 'expected an Image pinned by a full release tag or sha256 digest';
    }
    throw new Error(`${fields.join('.') || 'definition'}: ${detail}`);
  }
  if (!licenses.has(definition.icon.license)) throw new Error('icon.license: expected an SPDX license identifier');
  for (const [field, link] of [
    ['upstream.repository', definition.upstream.repository],
    ['upstream.documentation', definition.upstream.documentation],
    ['capacity.source', definition.capacity?.source],
  ]) {
    if (link && !URL.canParse(link)) throw new Error(`${field}: expected a valid HTTPS URL`);
  }
}

function inEntry(name, operation) {
  try {
    return operation();
  } catch (error) {
    throw new Error(`${name}/template.yaml: ${error.message}`);
  }
}

function loadCatalog(templates) {
  const slugs = new Map();
  const dirs = readdirSync(templates, { withFileTypes: true })
    .filter((dir) => dir.name !== '.gitkeep' || !dir.isFile())
    .sort((a, b) => a.name < b.name ? -1 : 1);
  for (const dir of dirs) {
    if (!slugPattern.test(dir.name) || !dir.isDirectory()) {
      throw new Error('templates: expected a kebab-case entry directory');
    }
    inEntry(dir.name, () => {
      const directory = join(templates, dir.name);
      const definition = readDefinition(directory);
      validateDefinition(definition);
      const other = slugs.get(definition.slug);
      if (other) throw new Error(`slug: duplicate (also used by ${other.name})`);
      slugs.set(definition.slug, { definition, name: dir.name, directory });
    });
  }
  const entries = Array.from(slugs.values(), ({ definition, name, directory }) => inEntry(name, () => {
    if (definition.slug !== name) throw new Error('slug: must match the entry directory name');
    const iconSvg = readIcon(directory, definition.icon.file);
    const guideMarkdown = readText(directory, definition.guide, 'guide');
    if (!guideMarkdown.trim()) throw new Error('guide: expected nonempty Markdown');
    return { definition, iconSvg, guideMarkdown };
  }));
  return { schemaVersion: 1, templates: entries };
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command !== 'validate' && command !== 'generate') throw new Error('expected validate or generate');
  const { values } = parseArgs({ args, options: {
    templates: { type: 'string', default: 'templates' },
    ...(command === 'generate' && {
      output: { type: 'string', default: 'catalog.json' },
      check: { type: 'boolean' },
    }),
  } });
  const catalog = loadCatalog(values.templates);
  if (command === 'validate') return;

  const bytes = Buffer.from(`${JSON.stringify(catalog, null, 2)}\n`);
  if (values.check) {
    try {
      if (readFileSync(values.output).equals(bytes)) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    throw new Error('Catalog is missing or stale; run npm run catalog:generate with the same paths');
  }

  const temp = mkdtempSync(join(dirname(values.output), '.catalog-'));
  try {
    const path = join(temp, 'catalog.json');
    writeFileSync(path, bytes);
    renameSync(path, values.output);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

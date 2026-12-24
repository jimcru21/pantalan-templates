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
  'capabilities', 'command', 'dockerSocket', 'domains', 'entrypoint', 'env', 'environment',
  'exec', 'hooks', 'hostMounts', 'links', 'mounts', 'node', 'password', 'privileged', 'project',
  'secrets', 'token', 'volumes',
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

function indexByName(items, field, index = new Map()) {
  for (const [i, item] of items.entries()) {
    if (index.has(item.name)) throw new Error(`${field}.${i}.name: duplicate name`);
    index.set(item.name, item);
  }
  return index;
}

function validateResources(definition) {
  const inputs = indexByName(definition.inputs ?? [], 'inputs');
  for (const [i, input] of (definition.inputs ?? []).entries()) {
    if ((input.type === 'enum') !== Object.hasOwn(input, 'choices')) {
      throw new Error(`inputs.${i}.choices: required for enum inputs and forbidden for other types`);
    }
    if (input.requiredWith) {
      const other = inputs.get(input.requiredWith);
      if (!other || other === input || input.required || other.required ||
          Object.hasOwn(input, 'default') || Object.hasOwn(other, 'default')) {
        throw new Error(`inputs.${i}.requiredWith: must connect two different optional inputs without defaults`);
      }
    }
    if (!Object.hasOwn(input, 'default')) continue;
    const value = input.default;
    const valid = input.type === 'enum' ? input.choices.includes(value)
      : input.type === 'integer' ? Number.isSafeInteger(value)
      : input.type === 'port' ? Number.isInteger(value) && value >= 1 && value <= 65535
      : ['string', 'boolean'].includes(input.type) && typeof value === input.type;
    if (!valid) throw new Error(`inputs.${i}.default: not permitted for this input type or outside its choices`);
  }

  function requiredInput(name, type, field) {
    const input = inputs.get(name);
    if (!input || input.type !== type || !input.required) {
      throw new Error(`${field}: must reference a required ${type} input`);
    }
  }

  const databases = definition.databases ?? [];
  const workloads = indexByName(definition.apps, 'apps');
  indexByName(databases, 'databases', workloads);
  const multiple = workloads.size > 1;
  if (multiple || definition.project) requiredInput(definition.project, 'project', 'project');

  const placements = new Set();
  function placement(node, field) {
    requiredInput(node, 'app-node', field);
    if (placements.has(node)) throw new Error(`${field}: each workload needs its own App Node input`);
    placements.add(node);
  }

  const hostnames = new Set();
  for (const [i, app] of definition.apps.entries()) {
    const path = `apps.${i}`;
    if (app.displayName) requiredInput(app.displayName, 'string', `${path}.displayName`);
    if (multiple || app.node) placement(app.node, `${path}.node`);
    indexByName(app.volumes ?? [], `${path}.volumes`);
    const mounts = new Set();
    for (const [j, volume] of (app.volumes ?? []).entries()) {
      if (mounts.has(volume.mountPath)) throw new Error(`${path}.volumes.${j}.mountPath: duplicate mount path`);
      mounts.add(volume.mountPath);
    }
    const domains = indexByName(app.domains ?? [], `${path}.domains`);
    if ((domains.size || app.readiness) && !app.httpPort) {
      throw new Error(`${path}.httpPort: required when declaring serving Domains or HTTP readiness`);
    }
    for (const [j, domain] of (app.domains ?? []).entries()) {
      const field = `${path}.domains.${j}.hostname`;
      requiredInput(domain.hostname, 'hostname', field);
      if (hostnames.has(domain.hostname)) throw new Error(`${field}: each Domain needs its own hostname input`);
      hostnames.add(domain.hostname);
    }

    indexByName(app.settings ?? [], `${path}.settings`);
    for (const [j, setting] of (app.settings ?? []).entries()) {
      const field = `${path}.settings.${j}`;
      const payload = {
        fixed: 'value', input: 'input', 'domain-https-origin': 'domain', 'local-random-argon2id-phc': 'generation',
      }[setting.source];
      for (const key of ['value', 'input', 'domain', 'generation']) {
        if (Object.hasOwn(setting, key) !== (key === payload)) {
          throw new Error(`${field}.${key}: incompatible with the selected source`);
        }
      }

      const secret = /(?:^|_)(?:PASSWORD|PASSWD|TOKEN|SECRET|KEY|CREDENTIALS?)$/u.test(setting.name);
      if (secret && ['fixed', 'domain-https-origin'].includes(setting.source)) {
        throw new Error(`${field}.source: credential settings must use a secret input or local hash generation`);
      }
      if (!secret && setting.source === 'local-random-argon2id-phc') {
        throw new Error(`${field}.source: local hash generation is only for credential settings`);
      }
      if (setting.source === 'input') {
        const input = inputs.get(setting.input);
        if (!input || ['project', 'app-node'].includes(input.type) || (secret && input.type !== 'secret')) {
          throw new Error(`${field}.input: must reference a compatible operator input`);
        }
      } else if (setting.source === 'domain-https-origin' && domains.get(setting.domain)?.scheme !== 'https') {
        throw new Error(`${field}.domain: must reference a serving HTTPS Domain on this App`);
      }
    }
  }
  for (const [i, database] of databases.entries()) placement(database.node, `databases.${i}.node`);
  return inputs;
}

function validateVaultwarden(definition, inputs) {
  const [app] = definition.apps;
  if (!definition.project) throw new Error('project: Vaultwarden requires a selected Project');
  const appName = inputs.get(app.displayName);
  if (!appName?.default) throw new Error('apps.0.displayName: Vaultwarden requires an editable App name with a default');
  if (!app.node) throw new Error('apps.0.node: Vaultwarden requires an explicit App Node');
  if (!/^[0-9]+\.[0-9]+\.[0-9]+$/u.test(definition.applicationVersion) ||
      !app.image.startsWith(`vaultwarden/server:${definition.applicationVersion}@sha256:`)) {
    throw new Error('apps.0.image: Vaultwarden requires a stable release tag matching applicationVersion and a digest');
  }
  if (app.httpPort !== 80) throw new Error('apps.0.httpPort: Vaultwarden requires internal HTTP port 80');
  if (app.storage !== 'sqlite') throw new Error('apps.0.storage: Vaultwarden requires SQLite');
  if (app.volumes?.length !== 1 || app.volumes[0].mountPath !== '/data') {
    throw new Error('apps.0.volumes: Vaultwarden requires one App-owned Volume mounted at /data');
  }
  if (app.domains?.length !== 1 || app.domains[0].scheme !== 'https') {
    throw new Error('apps.0.domains: Vaultwarden requires one serving HTTPS Domain');
  }
  if (app.readiness?.path !== '/alive') throw new Error('apps.0.readiness.path: expected /alive');
  const settings = new Map((app.settings ?? []).map((setting) => [setting.name, setting]));
  if (settings.get('DOMAIN')?.source !== 'domain-https-origin') {
    throw new Error('apps.0.settings.DOMAIN: must derive from the serving HTTPS Domain');
  }
  if (settings.get('SIGNUPS_ALLOWED')?.value !== false) {
    throw new Error('apps.0.settings.SIGNUPS_ALLOWED: must be fixed to false');
  }
  if (settings.get('ADMIN_TOKEN')?.source !== 'local-random-argon2id-phc') {
    throw new Error('apps.0.settings.ADMIN_TOKEN: must use local generation and supply only an Argon2id PHC hash');
  }
  function smtpInput(name, type, required = true) {
    const setting = settings.get(name);
    const input = inputs.get(setting?.input);
    if (setting?.source !== 'input' || input?.type !== type || input.required !== required || input.group !== 'advanced') {
      throw new Error(`apps.0.settings.${name}: must reference ${required ? 'a required' : 'an optional'} advanced ${type} input`);
    }
    return input;
  }

  const host = smtpInput('SMTP_HOST', 'hostname');
  if (host.name === app.domains[0].hostname) {
    throw new Error('apps.0.settings.SMTP_HOST: must use an input separate from the serving Domain hostname');
  }
  smtpInput('SMTP_FROM', 'email');
  const security = smtpInput('SMTP_SECURITY', 'enum');
  const port = smtpInput('SMTP_PORT', 'port');
  const username = smtpInput('SMTP_USERNAME', 'string', false);
  const password = smtpInput('SMTP_PASSWORD', 'secret', false);
  if (security.choices.length !== 2 || !security.choices.includes('starttls') || !security.choices.includes('force_tls') ||
      security.default === undefined) {
    throw new Error('apps.0.settings.SMTP_SECURITY: must offer only STARTTLS and implicit TLS, with a default');
  }
  if (port.default !== (security.default === 'starttls' ? 587 : 465)) {
    throw new Error('apps.0.settings.SMTP_PORT: default must match the transport (587 for STARTTLS, 465 for implicit TLS)');
  }
  if (username.requiredWith !== password.name || password.requiredWith !== username.name) {
    throw new Error('apps.0.settings.SMTP_USERNAME: username and secret password must be supplied together or both omitted');
  }

  // Other settings could bypass signup restrictions, TLS checks, admin authentication or the data mount.
  const allowed = new Set([
    'DOMAIN', 'SIGNUPS_ALLOWED', 'ADMIN_TOKEN',
    'SMTP_HOST', 'SMTP_FROM', 'SMTP_SECURITY', 'SMTP_PORT', 'SMTP_USERNAME', 'SMTP_PASSWORD',
  ]);
  for (const [i, { name }] of (app.settings ?? []).entries()) {
    if (allowed.has(name)) continue;
    const field = ['SIGNUPS_DOMAINS_WHITELIST', 'DISABLE_ADMIN_TOKEN'].includes(name) ? name : i;
    throw new Error(`apps.0.settings.${field}: not permitted in the unreleased Vaultwarden Template`);
  }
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
    } else if (/^\/apps\/\d+\/image$/u.test(instancePath)) {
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
  const inputs = validateResources(definition);
  if (definition.slug === 'vaultwarden') {
    if (definition.apps.length !== 1) throw new Error('apps: Vaultwarden requires exactly one App');
    if (definition.databases?.length) throw new Error('databases: Vaultwarden uses SQLite, not a separate Database');
    validateVaultwarden(definition, inputs);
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

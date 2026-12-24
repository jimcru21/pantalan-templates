import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const fixture = new URL('./fixtures/templates/', import.meta.url);
const cwd = new URL('../', import.meta.url);

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pantalan-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const templates = join(dir, 'templates');
  const output = join(dir, 'catalog.json');
  cpSync(fixture, templates, { recursive: true });
  return { templates, output, entry: join(templates, 'notes') };
}

function run(command, ...args) {
  const result = spawnSync('npm', ['run', '--silent', `catalog:${command}`, '--', ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

function succeeds(result) {
  assert.equal(result.status, 0, result.stderr);
}

test('validates and generates a self-contained single-App Catalog', (t) => {
  const { templates, output, entry } = setup(t);
  succeeds(run('validate', '--templates', templates));
  succeeds(run('generate', '--templates', templates, '--output', output));
  const catalog = JSON.parse(readFileSync(output, 'utf8'));
  const [template] = catalog.templates;
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.templates.length, 1);
  assert.deepEqual(template.definition, {
    schemaVersion: 1,
    slug: 'notes',
    revision: 2,
    applicationVersion: '1.2.3',
    name: 'Notes',
    category: 'Productivity',
    description: 'A single App for taking notes.',
    icon: { file: 'icon.svg', license: 'MIT', attribution: 'Pantalan Templates contributors' },
    guide: 'guide.md',
    upstream: { repository: 'https://example.com/notes/source', documentation: 'https://example.com/notes/docs' },
    capacity: { guidance: 'Start with 256 MiB of memory.', source: 'https://example.com/notes/requirements' },
    apps: [{ name: 'notes', image: 'example/notes:1.2.3' }],
  });
  assert.equal(template.iconSvg, readFileSync(join(entry, 'icon.svg'), 'utf8'));
  assert.equal(template.guideMarkdown, readFileSync(join(entry, 'guide.md'), 'utf8'));
});

test('rejects unsafe or invalid entries without exposing credentials or replacing a good Catalog', (t) => {
  const { templates, output, entry } = setup(t);
  const templatePath = join(entry, 'template.yaml');
  const source = readFileSync(templatePath, 'utf8');
  const iconPath = join(entry, 'icon.svg');
  const guidePath = join(entry, 'guide.md');
  const icon = readFileSync(iconPath, 'utf8');
  const guide = readFileSync(guidePath, 'utf8');
  const secret = 'fixture-secret-never-print';
  succeeds(run('generate', '--templates', templates, '--output', output));
  const good = readFileSync(output);

  function rejects(field, slug = 'notes', alsoValidate = false) {
    const commands = [
      ['generate', '--templates', templates, '--output', output],
      ...(alsoValidate ? [['validate', '--templates', templates]] : []),
    ];
    for (const [command, ...args] of commands) {
      const result = run(command, ...args);
      assert.equal(result.status, 1, `${command}, ${slug}, ${field}: ${result.stderr}`);
      assert.match(result.stderr, new RegExp(`${slug}/template\\.yaml: ${field.replaceAll('.', '\\.')}`));
      assert.ok(!`${result.stdout}${result.stderr}`.includes(secret));
      assert.deepEqual(readFileSync(output), good);
    }
  }

  for (const [field, changed] of [
    ['schemaVersion', source.replace('schemaVersion: 1', 'schemaVersion: 99')],
    ['apps.0.image', source.replace(':1.2.3', ':latest')],
    ['apps.0.image', source.replace(':1.2.3', '')],
    ['upstream.repository', source.replace('https://example.com/notes/source', `https://admin:${secret}@example.com/notes/source`)],
    ['icon.license', source.replace('license: MIT', 'license: not-a-license')],
    ['apps.0.environment', `${source}    environment: { PASSWORD: "${secret}" }\n`],
    ['apps.0.hooks', `${source}    hooks: ["${secret}"]\n`],
    ['apps.0.privileged', `${source}    privileged: true\n`],
    ['apps.0.mounts', `${source}    mounts: ["/var/run/docker.sock:/var/run/docker.sock"]\n`],
    ['apps.0.hostMounts', `${source}    hostMounts: ["/etc:/host"]\n`],
    ['apps.0.capabilities', `${source}    capabilities: ["SYS_ADMIN"]\n`],
    ['apps.0.image', source.replace('example/notes:1.2.3', '"${{ exec() }}"')],
    ['definition', `${source}name: "${secret}"\n`],
    ['definition', source.replace('name: Notes', `name: !exec "${secret}"`)],
    ['definition', source.replace('name: Notes', 'name: &title Notes').replace('category: Productivity', 'category: *title')],
    ['apps.0', `${source}    ${secret}: "secret in a key"\n`],
  ]) {
    writeFileSync(templatePath, changed);
    rejects(field);
  }
  writeFileSync(templatePath, source);

  rmSync(iconPath);
  rejects('icon.file');
  symlinkSync(guidePath, iconPath);
  rejects('icon.file');
  rmSync(iconPath);
  for (const badIcon of [
    '<svg',
    '<html/>',
    icon.replace('<path', '<script/> <path'),
    icon.replace('<path', `<path onload="${secret}"`),
    icon.replace('<path', '<image href="https://example.com/remote.png"/> <path'),
    icon.replace('<path', '<path fill="url(https://example.com/paint.svg)"'),
    `<?xml-stylesheet href="https://example.com/style.css"?>${icon}`,
    `<!DOCTYPE svg [<!ENTITY x "${secret}">]>${icon}`,
  ]) {
    writeFileSync(iconPath, badIcon);
    rejects('icon.file');
  }
  writeFileSync(iconPath, icon);

  rmSync(guidePath);
  rejects('guide');
  writeFileSync(guidePath, ' \n');
  rejects('guide');
  writeFileSync(guidePath, Buffer.from([0xff]));
  rejects('guide');
  writeFileSync(guidePath, guide);

  const other = join(templates, 'zzz');
  cpSync(entry, other, { recursive: true });
  rejects('slug: duplicate', 'zzz', true);
  writeFileSync(join(other, 'template.yaml'), source.replace('slug: notes', 'slug: zzz').replace('schemaVersion: 1', 'schemaVersion: 99'));
  rejects('schemaVersion', 'zzz', true);
});

test('reproduces bytes across discovery orders and detects drift without overwriting', (t) => {
  const { templates, output, entry } = setup(t);
  const generate = (...args) => run('generate', '--output', output, ...args);
  const reversed = join(templates, '..', 'reversed');
  mkdirSync(reversed);
  cpSync(entry, join(reversed, 'alpha'), { recursive: true });
  cpSync(entry, join(reversed, 'notes'), { recursive: true });
  cpSync(entry, join(templates, 'alpha'), { recursive: true });
  const source = readFileSync(join(entry, 'template.yaml'), 'utf8');
  const digestImage = `example/notes@sha256:${'a'.repeat(64)}`;
  const alpha = source.replace('slug: notes', 'slug: alpha')
    .replace('example/notes:1.2.3', digestImage)
    .replace(/^capacity:\n(?: {2}.*\n)+/m, '');
  for (const root of [templates, reversed]) writeFileSync(join(root, 'alpha', 'template.yaml'), alpha);

  const missing = generate('--templates', templates, '--check');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing.*catalog:generate/i);
  assert.throws(() => readFileSync(output), { code: 'ENOENT' });

  succeeds(generate('--templates', templates));
  const baseline = readFileSync(output);
  const definitions = JSON.parse(baseline).templates.map(({ definition }) => definition);
  assert.deepEqual(definitions.map(({ slug }) => slug), ['alpha', 'notes']);
  assert.equal(definitions[0].apps[0].image, digestImage);
  assert.ok(!Object.hasOwn(definitions[0], 'capacity'));
  for (const root of [templates, reversed, reversed]) {
    succeeds(generate('--templates', root));
    assert.deepEqual(readFileSync(output), baseline);
  }
  succeeds(generate('--templates', templates, '--check'));

  writeFileSync(join(entry, 'template.yaml'), source.replace('revision: 2', 'revision: 3'));
  const check = generate('--templates', templates, '--check');
  assert.equal(check.status, 1);
  assert.match(check.stderr, /stale.*catalog:generate/i);
  assert.deepEqual(readFileSync(output), baseline);
  succeeds(generate('--templates', templates));
  const { definition } = JSON.parse(readFileSync(output)).templates[1];
  assert.equal(definition.revision, 3);
  assert.equal(definition.applicationVersion, '1.2.3');
  succeeds(generate('--templates', templates, '--check'));
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse, stringify } from 'yaml';

const fixture = new URL('./fixtures/templates/', import.meta.url);
const multiResource = new URL('./fixtures/multi-resource/templates/', import.meta.url);
const cwd = new URL('../', import.meta.url);

function setup(t, source = fixture) {
  const dir = mkdtempSync(join(tmpdir(), 'pantalan-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const templates = join(dir, 'templates');
  const output = join(dir, 'catalog.json');
  cpSync(source, templates, { recursive: true });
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

test('publishes separately placed Apps and Databases with App-owned Domains and Volumes', (t) => {
  const { templates, output } = setup(t, multiResource);
  succeeds(run('validate', '--templates', templates));
  succeeds(run('generate', '--templates', templates, '--output', output));
  const [fixture] = JSON.parse(readFileSync(output, 'utf8')).templates;
  const { project, inputs, apps, databases } = fixture.definition;
  assert.equal(project, 'workspace');
  assert.deepEqual(inputs.find(({ name }) => name === project), { name: 'workspace', type: 'project', required: true });
  assert.deepEqual([...apps, ...databases].map(({ name, node }) => [name, node]), [
    ['web', 'web-node'], ['worker', 'worker-node'], ['records', 'sql-node'], ['queue', 'cache-node'],
  ]);
  assert.deepEqual(inputs.filter(({ type }) => type === 'app-node').map(({ name, required }) => [name, required]), [
    ['web-node', true], ['worker-node', true], ['sql-node', true], ['cache-node', true],
  ]);
  assert.deepEqual(databases.map(({ engine }) => engine), ['postgresql', 'redis']);
  assert.deepEqual(apps.map(({ name, domains }) => [name, domains]), [
    ['web', [
      { name: 'public', scheme: 'https', hostname: 'public-host' },
      { name: 'assets', scheme: 'https', hostname: 'assets-host' },
    ]],
    ['worker', [{ name: 'status', scheme: 'http', hostname: 'worker-host' }]],
  ]);
  assert.deepEqual(apps[0].volumes, [
    { name: 'uploads', mountPath: '/srv/uploads' },
    { name: 'exports', mountPath: '/srv/exports' },
  ]);
  assert.deepEqual(apps[0].settings, [
    { name: 'WEB_ORIGIN', source: 'domain-https-origin', domain: 'public' },
    { name: 'DATABASE_URL', source: 'input', input: 'sql-url' },
  ]);
  assert.equal(apps[1].volumes, undefined);
});

test('keeps test fixtures out of the default Catalog', (t) => {
  const { output } = setup(t);
  succeeds(run('generate', '--output', output));
  const { templates } = JSON.parse(readFileSync(output, 'utf8'));
  assert.deepEqual(templates.map(({ definition }) => definition.slug), ['vaultwarden']);
});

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

test('publishes the Vaultwarden deployment contract without resolving credentials', (t) => {
  const { output } = setup(t);
  succeeds(run('validate'));
  succeeds(run('generate', '--output', output));
  const { templates } = JSON.parse(readFileSync(output, 'utf8'));
  const { definition, iconSvg, guideMarkdown } = templates.find(({ definition }) => definition.slug === 'vaultwarden') ?? {};
  assert.ok(definition, 'Catalog must include Vaultwarden');
  const [app] = definition.apps;
  assert.deepEqual(app.settings.find(({ name }) => name === 'ADMIN_TOKEN'), {
    name: 'ADMIN_TOKEN',
    source: 'local-random-argon2id-phc',
    generation: { randomBytes: 32, display: 'once' },
  });
  assert.ok(!app.settings.some(({ name }) =>
    name === 'DISABLE_ADMIN_TOKEN' || name === 'SIGNUPS_DOMAINS_WHITELIST'));
  assert.ok(!JSON.stringify(definition).includes('$argon2id$'));
  assert.equal(definition.name, 'Vaultwarden');
  assert.equal(definition.category, 'Security');
  assert.match(definition.description, /password manager/i);
  assert.equal(definition.revision, 2);
  assert.equal(definition.applicationVersion, '1.38.0');
  assert.deepEqual(definition.icon, { file: 'icon.svg', license: 'MIT', attribution: 'Pantalan Templates contributors' });
  assert.match(iconSvg, /<svg\b/);
  assert.match(guideMarkdown, /persistence is not a backup/i);
  assert.deepEqual(definition.upstream, {
    repository: 'https://github.com/dani-garcia/vaultwarden',
    documentation: 'https://github.com/dani-garcia/vaultwarden/wiki',
  });
  assert.deepEqual(definition.project, 'project');
  assert.deepEqual(definition.inputs.filter(({ group }) => group !== 'advanced'), [
    { name: 'project', type: 'project', required: true },
    { name: 'app-node', type: 'app-node', required: true },
    { name: 'app-name', type: 'string', required: true, default: 'Vaultwarden' },
    { name: 'hostname', type: 'hostname', required: true },
  ]);
  assert.equal(definition.apps.length, 1);
  const { settings, ...workload } = app;
  assert.deepEqual(workload, {
    name: 'vaultwarden',
    displayName: 'app-name',
    node: 'app-node',
    image: 'vaultwarden/server:1.38.0@sha256:56a42f2a8c00a9cdc4ba9e4bcbbe752799d2fa602544b380aa487ca1013ff950',
    httpPort: 80,
    storage: 'sqlite',
    volumes: [{ name: 'vault-data', mountPath: '/data' }],
    domains: [{ name: 'public', scheme: 'https', hostname: 'hostname' }],
    readiness: { path: '/alive' },
  });
  assert.deepEqual(settings.find(({ name }) => name === 'DOMAIN'),
    { name: 'DOMAIN', source: 'domain-https-origin', domain: 'public' });
  assert.deepEqual(settings.find(({ name }) => name === 'SIGNUPS_ALLOWED'),
    { name: 'SIGNUPS_ALLOWED', source: 'fixed', value: false });
});

test('declares encrypted SMTP with STARTTLS defaults and accepts implicit TLS on 465', (t) => {
  const { templates, output } = setup(t);
  const entry = join(templates, 'vaultwarden');
  cpSync(new URL('../templates/vaultwarden/', import.meta.url), entry, { recursive: true });
  const templatePath = join(entry, 'template.yaml');

  function inspect(transport, port) {
    succeeds(run('validate', '--templates', templates));
    succeeds(run('generate', '--templates', templates, '--output', output));
    const { definition } = JSON.parse(readFileSync(output)).templates.find(({ definition }) => definition.slug === 'vaultwarden');
    const inputs = new Map(definition.inputs.map(({ name, ...input }) => [name, input]));
    const bindings = definition.apps[0].settings.filter(({ name }) => name.startsWith('SMTP_'));
    const smtp = Object.fromEntries(bindings.map(({ name, source, input }) => {
      assert.equal(source, 'input');
      return [name, inputs.get(input)];
    }));
    const settingInput = (name) => bindings.find((setting) => setting.name === name).input;
    assert.deepEqual(smtp, {
      SMTP_HOST: { type: 'hostname', required: true, group: 'advanced' },
      SMTP_FROM: { type: 'email', required: true, group: 'advanced' },
      SMTP_SECURITY: { type: 'enum', required: true, group: 'advanced', choices: ['starttls', 'force_tls'], default: transport },
      SMTP_PORT: { type: 'port', required: true, group: 'advanced', default: port },
      SMTP_USERNAME: { type: 'string', required: false, group: 'advanced', requiredWith: settingInput('SMTP_PASSWORD') },
      SMTP_PASSWORD: { type: 'secret', required: false, group: 'advanced', requiredWith: settingInput('SMTP_USERNAME') },
    });
  }

  inspect('starttls', 587);
  const alternative = parse(readFileSync(templatePath, 'utf8'));
  alternative.inputs.find(({ name }) => name === 'smtp-security').default = 'force_tls';
  alternative.inputs.find(({ name }) => name === 'smtp-port').default = 465;
  writeFileSync(templatePath, stringify(alternative));
  inspect('force_tls', 465);
});

function rejectsBoth(templates, output, slug, field, good, secret) {
  for (const [command, options] of [['validate', []], ['generate', ['--output', output]]]) {
    const { status, stderr, stdout } = run(command, '--templates', templates, ...options);
    assert.equal(status, 1, `${command} accepted ${slug}/${field}`);
    assert.ok(stderr.startsWith(`${slug}/template.yaml: ${field}:`), stderr);
    if (secret) assert.ok(!`${stdout}${stderr}`.includes(secret));
    assert.deepEqual(readFileSync(output), good);
  }
}

test('rejects invalid multi-resource blueprints without replacing the good Catalog', (t) => {
  const { templates, output } = setup(t, multiResource);
  const templatePath = join(templates, 'workbench', 'template.yaml');
  const definition = parse(readFileSync(templatePath, 'utf8'));
  succeeds(run('generate', '--templates', templates, '--output', output));
  const good = readFileSync(output);

  for (const [field, change] of [
    ['apps.1.name', ({ apps }) => { apps[1].name = 'web'; }],
    ['databases.1.name', ({ databases }) => { databases[1].name = 'records'; }],
    ['databases.0.name', ({ databases }) => { databases[0].name = 'web'; }],
    ['apps', (draft) => { draft.apps = []; }],
    ['project', (draft) => { delete draft.project; }],
    ['project', (draft) => { draft.project = 'missing'; }],
    ['project', (draft) => { draft.project = { node: 'web-node' }; }],
    ['apps.1.node', ({ apps }) => { delete apps[1].node; }],
    ['databases.1.node', ({ databases }) => { delete databases[1].node; }],
    ['apps.1.node', ({ apps }) => { apps[1].node = 'web-node'; }],
    ['databases.0.node', ({ databases }) => { databases[0].node = 'worker-node'; }],
    ['databases.1.node', ({ databases }) => { databases[1].node = 'sql-node'; }],
    ['apps.1.node', ({ apps }) => { apps[1].node = 'missing'; }],
    ['databases.0.node', ({ databases }) => { databases[0].node = 'workspace'; }],
    ['databases.0.node', ({ inputs }) => { inputs[3].required = false; }],
    ['databases.0.engine', ({ databases }) => { databases[0].engine = 'sqlite'; }],
    ['databases.0.domains', ({ databases, apps }) => { databases[0].domains = structuredClone(apps[0].domains); }],
    ['databases.0.project', ({ databases }) => { databases[0].project = 'other'; }],
    ['apps.0.volumes.1.name', ({ apps }) => { apps[0].volumes[1].name = 'uploads'; }],
    ['apps.0.volumes.1.mountPath', ({ apps }) => { apps[0].volumes[1].mountPath = '/srv/uploads'; }],
    ['apps.0.volumes.0.node', ({ apps }) => { apps[0].volumes[0].node = 'worker-node'; }],
    ['apps.0.domains.1.name', ({ apps }) => { apps[0].domains[1].name = 'public'; }],
    ['apps.1.domains.0.hostname', ({ apps }) => { apps[1].domains[0].hostname = 'assets-host'; }],
    ['apps.1.domains.0.hostname', ({ apps }) => { apps[1].domains[0].hostname = 'missing'; }],
    ['apps.1.httpPort', ({ apps }) => { delete apps[1].httpPort; }],
    ['apps.0.settings.0.domain', ({ apps }) => { apps[0].domains.shift(); }],
    ['apps.0.settings.0.domain', ({ apps }) => {
      apps[1].domains[0].scheme = 'https';
      apps[0].settings[0].domain = 'status';
    }],
    ['apps.0.settings.1.input', ({ apps }) => { apps[0].settings[1].input = 'missing'; }],
    ['apps.1.image', ({ apps }) => { apps[1].image = ':latest'; }],
    ['links', (draft) => { draft.links = [{ from: 'web', to: 'records' }]; }],
  ]) {
    const draft = structuredClone(definition);
    change(draft);
    writeFileSync(templatePath, stringify(draft));
    rejectsBoth(templates, output, 'workbench', field, good);
  }
});

test('checks declared input types and setting sources without resolving operator values', (t) => {
  const { templates, output, entry } = setup(t);
  const templatePath = join(entry, 'template.yaml');
  const definition = parse(readFileSync(templatePath, 'utf8'));
  const [app] = definition.apps;
  definition.inputs = [
    { name: 'host', type: 'hostname', required: true },
    { name: 'allow-signup', type: 'boolean', required: true, default: true },
    { name: 'service-key', type: 'secret', required: false },
    { name: 'theme', type: 'enum', required: false, choices: ['light', 'dark'], default: 'dark' },
  ];
  app.httpPort = 8080;
  app.domains = [{ name: 'public', scheme: 'https', hostname: 'host' }];
  app.settings = [
    { name: 'PUBLIC_URL', source: 'domain-https-origin', domain: 'public' },
    { name: 'SIGNUPS_ALLOWED', source: 'input', input: 'allow-signup' },
    { name: 'SIGNUPS_DOMAINS_WHITELIST', source: 'fixed', value: 'example.com' },
    { name: 'SERVICE_KEY', source: 'input', input: 'service-key' },
    { name: 'THEME', source: 'input', input: 'theme' },
  ];
  writeFileSync(templatePath, stringify(definition));
  succeeds(run('generate', '--templates', templates, '--output', output));
  const good = readFileSync(output);
  assert.deepEqual(JSON.parse(good).templates[0].definition, definition);

  const secret = 'fixture-credential-never-echo';
  for (const [field, change] of [
    ['inputs.1.default', ({ inputs }) => { inputs[1].default = 'true'; }],
    ['inputs.2.default', ({ inputs }) => { inputs[2].default = secret; }],
    ['inputs.3.default', ({ inputs }) => { inputs[3].default = 'neon'; }],
    ['inputs.4.name', ({ inputs }) => inputs.push({ ...inputs[0] })],
    ['project', (draft) => { draft.project = 'host'; }],
    ['apps.0.domains.0.hostname', ({ apps }) => { apps[0].domains[0].hostname = 'unknown'; }],
    ['apps.0.settings.0.domain', ({ apps }) => { apps[0].domains[0].scheme = 'http'; }],
    ['apps.0.settings.0.domain', ({ apps }) => { apps[0].settings[0].domain = 'unknown'; }],
    ['apps.0.settings.1.input', ({ apps }) => { apps[0].settings[1].input = 'unknown'; }],
    ['apps.0.settings.2.input', ({ apps }) => { apps[0].settings[2].input = 'allow-signup'; }],
    ['apps.0.settings.3.source', ({ apps }) => { apps[0].settings[3] = { name: 'SERVICE_KEY', source: 'generated', value: secret }; }],
    ['apps.0.settings.3.source', ({ apps }) => { apps[0].settings[3] = { name: 'SERVICE_KEY', source: 'fixed', value: secret }; }],
    ['apps.0.settings.3.input', ({ apps }) => { apps[0].settings[3].input = 'theme'; }],
  ]) {
    const draft = structuredClone(definition);
    change(draft);
    writeFileSync(templatePath, stringify(draft));
    rejectsBoth(templates, output, 'notes', field, good, secret);
  }
});

test('rejects Vaultwarden persistence, HTTPS and onboarding regressions', (t) => {
  const { templates, output } = setup(t);
  const entry = join(templates, 'vaultwarden');
  cpSync(new URL('../templates/vaultwarden/', import.meta.url), entry, { recursive: true });
  const templatePath = join(entry, 'template.yaml');
  const definition = parse(readFileSync(templatePath, 'utf8'));
  succeeds(run('generate', '--templates', templates, '--output', output));
  const good = readFileSync(output);
  const marker = 'fixture-credential-never-echo';
  const index = (name) => definition.apps[0].settings.findIndex((setting) => setting.name === name);
  const admin = index('ADMIN_TOKEN');
  const password = index('SMTP_PASSWORD');
  const added = definition.apps[0].settings.length;
  const input = (name) => definition.inputs.findIndex((input) => input.name === name);
  const smtpPassword = input('smtp-password');
  const smtpSecurity = input('smtp-security');
  const smtpPort = input('smtp-port');

  for (const [field, change] of [
    ['apps.0.volumes', (app) => { delete app.volumes; }],
    ['apps.0.volumes', (app) => { app.volumes[0].mountPath = '/tmp'; }],
    ['apps.0.domains', (app) => { delete app.domains; app.settings.shift(); }],
    ['apps.0.settings.0.domain', (app) => { app.domains[0].scheme = 'http'; }],
    ['apps.0.readiness.path', (app) => { app.readiness.path = '/'; }],
    ['apps.0.settings.SIGNUPS_ALLOWED', (app) => { app.settings[1].value = true; }],
    ['apps.0.settings.SIGNUPS_DOMAINS_WHITELIST', (app) => {
      app.settings.push({ name: 'SIGNUPS_DOMAINS_WHITELIST', source: 'fixed', value: 'example.com' });
    }],
    [`apps.0.settings.${added}.source`, (app) => {
      app.settings.push({ name: 'DISABLE_ADMIN_TOKEN', source: 'fixed', value: true });
    }],
    ['apps.0.settings.ADMIN_TOKEN', (app) => { app.settings.splice(admin, 1); }],
    [`apps.0.settings.${admin}.source`, (app) => {
      app.settings[admin] = { name: 'ADMIN_TOKEN', source: 'fixed', value: `$argon2id$${marker}` };
    }],
    [`apps.0.settings.${admin}.value`, (app) => { app.settings[admin].value = marker; }],
    ['apps.0.settings.ADMIN_TOKEN', (app) => {
      app.settings[admin] = { name: 'ADMIN_TOKEN', source: 'input', input: 'smtp-password' };
    }],
    [`apps.0.settings.${admin}.generation.display`, (app) => { app.settings[admin].generation.display = marker; }],
    [`apps.0.settings.${password}.source`, (app) => {
      app.settings[password] = { name: 'SMTP_PASSWORD', source: 'fixed', value: marker };
    }],
    [`apps.0.settings.${password}.input`, (app) => { app.settings[password].input = 'not-declared'; }],
    [`inputs.${smtpPassword}.default`, (_app, inputs) => {
      delete inputs[smtpPassword].requiredWith;
      delete inputs[input('smtp-username')].requiredWith;
      inputs[smtpPassword].default = marker;
    }],
    ['apps.0.settings.SMTP_SECURITY', (_app, inputs) => {
      inputs[smtpSecurity].choices.push('off');
      inputs[smtpSecurity].default = 'off';
    }],
    [`apps.0.settings.${added}`, (app) => {
      app.settings.push({ name: 'SMTP_ACCEPT_INVALID_CERTS', source: 'fixed', value: true });
    }],
    ['apps.0.settings.SMTP_PORT', (_app, inputs) => { inputs[smtpPort].default = 465; }],
    [`inputs.${smtpPort}.default`, (_app, inputs) => { inputs[smtpPort].default = 65536; }],
    ['apps.0.settings.SMTP_USERNAME', (_app, inputs) => { delete inputs[smtpPassword].requiredWith; }],
    [`inputs.${smtpPassword}.requiredWith`, (_app, inputs) => { inputs[smtpPassword].requiredWith = 'not-declared'; }],
  ]) {
    const draft = structuredClone(definition);
    change(draft.apps[0], draft.inputs);
    writeFileSync(templatePath, stringify(draft));
    rejectsBoth(templates, output, 'vaultwarden', field, good, marker);
  }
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

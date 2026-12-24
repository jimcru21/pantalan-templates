const smtpRules = {
  SMTP_HOST: ['hostname'],
  SMTP_FROM: ['email'],
  SMTP_SECURITY: ['enum'],
  SMTP_PORT: ['port'],
  SMTP_USERNAME: ['string', false],
  SMTP_PASSWORD: ['secret', false],
};

export function validateVaultwarden(definition, inputs) {
  const [app] = definition.apps;
  if (definition.apps.length !== 1) throw new Error('apps: Vaultwarden requires exactly one App');
  if (definition.databases?.length) throw new Error('databases: Vaultwarden uses SQLite, not a separate Database');
  const appName = inputs.get(app.displayName);
  if (!appName?.default) throw new Error('apps.0.displayName: Vaultwarden requires an editable App name with a default');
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

  const smtp = {};
  for (const [name, [type, required = true]] of Object.entries(smtpRules)) {
    const setting = settings.get(name);
    const input = inputs.get(setting?.input);
    if (setting?.source !== 'input' || input?.type !== type || input.required !== required || input.group !== 'advanced') {
      throw new Error(`apps.0.settings.${name}: must reference ${required ? 'a required' : 'an optional'} advanced ${type} input`);
    }
    smtp[name] = input;
  }
  const { SMTP_HOST: host, SMTP_SECURITY: security, SMTP_PORT: port, SMTP_USERNAME: username, SMTP_PASSWORD: password } = smtp;
  if (host.name === app.domains[0].hostname) {
    throw new Error('apps.0.settings.SMTP_HOST: must use an input separate from the serving Domain hostname');
  }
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

  // Unknown settings could override signup, TLS, admin authentication or the data mount.
  for (const [i, { name, source, value }] of (app.settings ?? []).entries()) {
    if (Object.hasOwn(smtpRules, name) || ['DOMAIN', 'SIGNUPS_ALLOWED', 'ADMIN_TOKEN'].includes(name)) continue;
    if (name === 'LOG_LEVEL') {
      if (source !== 'fixed' || !['info', 'warn', 'error'].includes(value)) {
        throw new Error('apps.0.settings.LOG_LEVEL: must be fixed to info, warn or error');
      }
      continue;
    }
    const field = name === 'SIGNUPS_DOMAINS_WHITELIST' ? name : i;
    throw new Error(`apps.0.settings.${field}: not permitted in the Vaultwarden Template`);
  }
}

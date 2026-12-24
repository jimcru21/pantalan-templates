import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = new URL('../', import.meta.url);
const fixture = fileURLToPath(new URL('./fixtures/release/templates/', import.meta.url));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function run(command, templates, ...args) {
  const result = spawnSync('npm', ['run', '--silent', `catalog:${command}`, '--', '--templates', templates, ...args], { cwd, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command}: ${result.stderr}`);
}

// The public validation and generation commands are the only Catalog boundary.
test('rehearses a repeatable Catalog release whose digest changes with the content', (t) => {
  run('validate', fixture);
  const dir = mkdtempSync(join(tmpdir(), 'pantalan-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const templates = join(dir, 'templates');
  cpSync(fixture, templates, { recursive: true });

  function generate(name) {
    const path = join(dir, name);
    run('generate', templates, '--output', path);
    return readFileSync(path);
  }

  const first = generate('catalog.json');
  const repeat = generate('repeat.json');
  assert.deepEqual(repeat, first, 'same inputs must produce identical bytes');
  const [entry] = JSON.parse(first).templates;
  assert.equal(entry.definition.slug, 'rehearsal');
  assert.match(entry.iconSvg, /<svg\b/);
  assert.match(entry.guideMarkdown, /Local rehearsal only/);

  const guide = '# Rehearsal\n\nUpdated operator guidance for the digest check.\n';
  writeFileSync(join(templates, 'rehearsal', 'guide.md'), guide);
  run('validate', templates);
  const changed = generate('changed.json');
  assert.equal(JSON.parse(changed).templates[0].guideMarkdown, guide);
  assert.notEqual(sha256(changed), sha256(first), 'updated content must change the digest');
  t.diagnostic(`SHA-256 original and repeat: ${sha256(first)}; changed: ${sha256(changed)}`);
});

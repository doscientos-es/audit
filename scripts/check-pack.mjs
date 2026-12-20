import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const dir = mkdtempSync(join(tmpdir(), 'audit-pack-'))
try {
  const versions = []
  const installDir = join(dir, 'consumer')
  mkdirSync(installDir)
  for (const part of ['core', 'supabase']) {
    const pkg = JSON.parse(readFileSync('packages/audit-' + part + '/package.json', 'utf8'))
    versions.push(pkg.version)
    execFileSync('pnpm', ['--dir', 'packages/audit-' + part, 'pack', '--pack-destination', dir], {
      stdio: 'inherit',
    })
    const tar = join(dir, 'doscientos-audit-' + part + '-' + pkg.version + '.tgz')
    const manifest = JSON.parse(
      execFileSync('tar', ['-xOzf', tar, 'package/package.json'], { encoding: 'utf8' }),
    )
    const files = execFileSync('tar', ['-tzf', tar], { encoding: 'utf8' }).trim().split(/\r?\n/)
    assert.equal(manifest.name, pkg.name)
    assert.equal(manifest.version, pkg.version)
    assert.doesNotMatch(JSON.stringify(manifest.dependencies ?? {}), /workspace:/)
    assert.ok(
      files.every((f) =>
        /^package\/(dist\/|README.md$|LICENSE$|CHANGELOG.md$|package.json$|sql\/001_audit.sql$)/.test(
          f,
        ),
      ),
      'Unexpected private files in package',
    )
    if (part === 'supabase') {
      assert.equal(manifest.dependencies['@doscientos/audit-core'], '^' + versions[0])
      assert.ok(files.includes('package/sql/001_audit.sql'))
      assert.ok(files.includes('package/dist/server.d.ts'))
    }
    const target = join(installDir, 'node_modules', '@doscientos', 'audit-' + part)
    mkdirSync(target, { recursive: true })
    execFileSync('tar', ['-xzf', tar, '--strip-components=1', '-C', target])
  }
  assert.equal(versions[0], versions[1])
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "import {parseAuditEvent} from '@doscientos/audit-core'; import {createAuditReader} from '@doscientos/audit-supabase'; import {createAuditWriter} from '@doscientos/audit-supabase/server'; if (![parseAuditEvent,createAuditReader,createAuditWriter].every(x=>typeof x==='function')) process.exit(1)",
    ],
    { cwd: installDir, stdio: 'inherit' },
  )
  execFileSync(
    process.execPath,
    [
      '-e',
      "if(typeof require('@doscientos/audit-core').parseAuditEvent!=='function'||typeof require('@doscientos/audit-supabase').createAuditReader!=='function'||typeof require('@doscientos/audit-supabase/server').createAuditWriter!=='function') process.exit(1); require.resolve('@doscientos/audit-supabase/sql/001_audit.sql')",
    ],
    { cwd: installDir, stdio: 'inherit' },
  )
  console.log('Both package tarballs validated (ESM, CJS, SQL, matching dependency).')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

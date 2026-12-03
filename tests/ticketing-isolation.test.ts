// Database isolation — the confirmation that ticketing cannot reach the
// website's own database.
//
// This is asserted rather than documented because a document is followed
// carefully and still got wrong at 11 p.m. in December. The separation is:
//
//   1. ticketing reads ONE purpose-built variable, with NO fallback to
//      DATABASE_URL — which every environment has set, including Production;
//   2. it refuses outright if that variable's value matches the live one;
//   3. unset means the in-memory store, which cannot sell a ticket and says
//      so, rather than a silent connection to somewhere real.
//
// scripts/migrate-ticketing.ts and scripts/ticketing-staff.ts carry the same
// refusal, plus one the variable names cannot give: they check the TARGET
// DATABASE for a `registrations` table, which catches a correctly-named
// variable pointing at the wrong database. That check needs a database and so
// is covered in tests/ticketing-postgres.test.ts, where it is skipped.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { ticketingDatabaseUrl, usingDurableStore } from '../lib/ticketing/server.ts'

const LIVE = 'postgres://live:secret@live.example/njs_production'
const TICKETING = 'postgres://tkt:secret@isolated.example/njs_ticketing'

const VARIABLES = [
  'TICKETING_DATABASE_URL',
  'DATABASE_URL',
  'POSTGRES_URL',
  'DATABASE_URL_UNPOOLED',
  'POSTGRES_URL_NON_POOLING',
] as const

/** Runs `work` with exactly these variables set, and restores the rest. */
function withEnv(values: Partial<Record<(typeof VARIABLES)[number], string>>, work: () => void) {
  const saved = new Map<string, string | undefined>()
  for (const name of VARIABLES) {
    saved.set(name, process.env[name])
    delete process.env[name]
  }
  try {
    for (const name of Object.keys(values)) {
      process.env[name] = values[name as (typeof VARIABLES)[number]]!
    }
    work()
  } finally {
    for (const name of VARIABLES) {
      const previous = saved.get(name)
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    }
  }
}

test('with no ticketing database configured, the in-memory store is used', () => {
  withEnv({ DATABASE_URL: LIVE, POSTGRES_URL: LIVE }, () => {
    // The live database is RIGHT THERE in the environment, as it is on every
    // deployment. Ticketing must not pick it up.
    assert.equal(ticketingDatabaseUrl(), undefined)
    assert.equal(usingDurableStore(), false)
  })
})

test('ticketing never falls back to DATABASE_URL or its relatives', () => {
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING'] as const) {
    withEnv({ [name]: LIVE }, () => {
      assert.equal(
        ticketingDatabaseUrl(),
        undefined,
        `${name} must not be used as a ticketing connection string`,
      )
    })
  }
})

test('a purpose-built variable is used, and only that', () => {
  withEnv({ TICKETING_DATABASE_URL: TICKETING, DATABASE_URL: LIVE }, () => {
    assert.equal(ticketingDatabaseUrl(), TICKETING)
    assert.equal(usingDurableStore(), true)
  })
})

test('it refuses to start if pointed at the live database by copy-and-paste', () => {
  // The realistic mistake: somebody copies the working connection string into
  // the new variable. Loud at startup beats quiet and destructive.
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING'] as const) {
    withEnv({ TICKETING_DATABASE_URL: LIVE, [name]: LIVE }, () => {
      assert.throws(
        () => ticketingDatabaseUrl(),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, new RegExp(`same as ${name}`))
          assert.match(error.message, /Refusing to start/)
          // And the refusal must not print the credential it is refusing.
          assert.equal(error.message.indexOf('secret'), -1)
          return true
        },
        `a value equal to ${name} must be refused`,
      )
    })
  }
})

test('a different database in the same cluster is allowed', () => {
  // Isolation is about which database, not which host. A separate database on
  // the same server is a legitimate arrangement; refusing it would push people
  // towards sharing one instead.
  withEnv({
    TICKETING_DATABASE_URL: 'postgres://tkt:secret@live.example/njs_ticketing',
    DATABASE_URL: LIVE,
  }, () => {
    assert.equal(ticketingDatabaseUrl(), 'postgres://tkt:secret@live.example/njs_ticketing')
  })
})

test('the registrations store and the ticketing store read different variables', () => {
  // Read from the source rather than asserted from memory, because this is the
  // property that keeps the two apart and it is one import away from being
  // lost.
  const registrations = readFileSync('lib/registrations/store.ts', 'utf8')
  const ticketing = readFileSync('lib/ticketing/server.ts', 'utf8')

  // Registrations legitimately reads DATABASE_URL — it is the site's own data.
  assert.match(registrations, /process\.env\.DATABASE_URL/)
  assert.equal(registrations.indexOf('TICKETING_DATABASE_URL'), -1)

  // Ticketing reads its own, and the only places DATABASE_URL appears are the
  // refusal list.
  assert.match(ticketing, /process\.env\.TICKETING_DATABASE_URL/)
  assert.equal(
    /process\.env\.DATABASE_URL\b/.test(ticketing),
    false,
    'lib/ticketing must not read DATABASE_URL directly',
  )
})

test('no ticketing module imports the registrations store', () => {
  // The two systems share normalisation helpers deliberately — there should be
  // one answer to "what does a Nigerian telephone number look like". They must
  // not share a database connection.
  const offenders: string[] = []
  for (const file of ticketingFiles()) {
    const text = readFileSync(file, 'utf8')
    if (/from '.*registrations\/store/.test(text)) offenders.push(file)
    if (/registrations\.(save|countRecent)/.test(text)) offenders.push(file)
  }
  assert.deepEqual(offenders, [])
})

test('no ticketing SQL touches the registrations table, except the rollback saying it does not', () => {
  for (const file of readdirSync('lib/ticketing/migrations')) {
    const text = readFileSync(join('lib/ticketing/migrations', file), 'utf8')
    const statements = text
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
    assert.equal(
      /registrations/i.test(statements),
      false,
      `${file} must not reference the registrations table in a statement`,
    )
    // And no schema-wide drop, which would take registrations with it if the
    // file were ever pointed at the wrong database.
    assert.equal(/drop\s+schema/i.test(statements), false, `${file} must not drop a schema`)
  }
})

test('the rollback drops ticketing tables by name, never with cascade', () => {
  const text = readFileSync('lib/ticketing/migrations/rollback_ticketing.sql', 'utf8')
  const statements = text
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')

  // `cascade` would quietly take an unknown dependency with it. Failing loudly
  // is the whole point of a rollback somebody is running under pressure.
  assert.equal(/cascade/i.test(statements), false)
  // One transaction, so a failure part-way leaves the schema as it was.
  assert.match(statements, /^\s*begin;/m)
  assert.match(statements, /^\s*commit;/m)
  // And pgcrypto is left alone: registrations uses gen_random_uuid().
  assert.equal(/drop\s+extension/i.test(statements), false)
})

test('both scripts carry the same refusal as the library', () => {
  for (const script of ['scripts/migrate-ticketing.ts', 'scripts/ticketing-staff.ts']) {
    const text = readFileSync(script, 'utf8')
    assert.match(text, /TICKETING_DATABASE_URL/)
    for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING']) {
      assert.ok(text.includes(name), `${script} must refuse a value matching ${name}`)
    }
    assert.match(text, /Refusing to run/)
  }
})

test('the migration runner defaults to a dry run and guards the rollback', () => {
  const text = readFileSync('scripts/migrate-ticketing.ts', 'utf8')
  // Opposite default from scripts/migrate.mjs, deliberately: that one applies
  // one idempotent table, this one applies two migrations to a database that
  // will hold money records.
  assert.match(text, /--apply/)
  assert.match(text, /Dry run: nothing was applied/)
  // The isolation check the variable names cannot give.
  assert.match(text, /table_name = 'registrations'/)
  // A rollback must name its target, typed by hand.
  assert.match(text, /--confirm/)
})

function ticketingFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry)) out.push(path)
    }
  }
  walk('lib/ticketing')
  walk('app/api/ticketing')
  return out
}

// ---------------------------------------------------------------------------
// The verification script
// ---------------------------------------------------------------------------

test('the isolation verification script cannot write, and says why', () => {
  const text = readFileSync('scripts/verify-ticketing-isolation.ts', 'utf8')

  // Read-only at the SERVER, not merely by convention: a future edit that
  // tried to write would be refused by Postgres rather than by review.
  assert.match(text, /default_transaction_read_only=on/)
  assert.equal(/\b(insert|update|delete|drop|alter|create)\s+(into|table|from|extension)/i.test(text), false)

  // It must check the target database, not just the variable's name.
  assert.match(text, /table_name = any/)
  assert.match(text, /registrations/)

  // And it must never print a credential. The only thing taken from the URL
  // is the host and the database name.
  assert.match(text, /parsed\.hostname/)
  assert.equal(text.indexOf('parsed.password'), -1)
  assert.equal(text.indexOf('parsed.username'), -1)
  assert.equal(text.indexOf('console.log(url)'), -1)
})

test('the verification script reports findings before it opens a connection', () => {
  // A database already judged wrong should not be connected to at all, and a
  // connection failure must not hide a finding already in hand.
  const text = readFileSync('scripts/verify-ticketing-isolation.ts', 'utf8')
  const stopIndex = text.indexOf('if (findings.some((f) => !f.ok))')
  const poolIndex = text.indexOf('new pg.Pool')
  assert.ok(stopIndex > 0, 'the early-stop must exist')
  assert.ok(poolIndex > stopIndex, 'the early-stop must come before the connection')
})

test('the migration runner refuses a rollback before connecting', () => {
  // An operator who forgets --confirm should be told immediately, not after a
  // connection attempt that may fail and hide the real problem.
  const text = readFileSync('scripts/migrate-ticketing.ts', 'utf8')
  const guard = text.indexOf('--rollback needs --confirm')
  const pool = text.indexOf('new pg.Pool')
  assert.ok(guard > 0)
  assert.ok(pool > guard, 'the rollback guard must come before the connection')
})

test('neither script prints a stack trace with the connection string in it', () => {
  // A failure message gets pasted into a chat or a ticket. It has to be safe
  // to paste.
  const runner = readFileSync('scripts/migrate-ticketing.ts', 'utf8')
  assert.match(runner, /reportConnectionFailure/)
  // The specific failures an operator will actually hit, named rather than
  // dumped: wrong host, wrong credential, database not created yet.
  for (const code of ['ENOTFOUND', '28P01', '3D000']) {
    assert.ok(runner.includes(code), `the runner should explain ${code}`)
  }
})

// ---------------------------------------------------------------------------
// Role permissions — hard failures, both directions
// ---------------------------------------------------------------------------
//
// These assert the SOURCE of the verification script rather than its runtime
// behaviour, because every one of these checks needs a live database and none
// exists yet. They are here because the distinction between "fails" and
// "mentions" is exactly what was asked to change, and a source assertion holds
// that distinction in place against a future edit that softens it back.
//
// The runtime proof is the script's own output against the real target, which
// is step 2 of docs/ticketing-provisioning-runbook.md §4.

const ISOLATION_SCRIPT = 'scripts/verify-ticketing-isolation.ts'

test('a role reaching another database is a failure, not a note', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')

  // The soft note this replaced pushed a finding with ok: true directly,
  // bypassing the fail() helper. Only the two helpers may push, so a "pass
  // with a worry" cannot be smuggled back in.
  const pushes = text.split('findings.push({').length - 1
  assert.equal(
    pushes,
    2,
    'only pass() and fail() may push a finding; found a third call site',
  )
  assert.match(text, /function pass\([\s\S]{0,120}findings\.push\(\{ ok: true/)
  assert.match(text, /function fail\([\s\S]{0,120}findings\.push\(\{ ok: false/)

  for (const phrase of [
    'this role reaches only its own database',
    'the peer ticketing role cannot connect here',
    'this credential cannot open the peer database',
    'PUBLIC cannot connect to this database',
  ]) {
    assert.ok(text.includes(phrase), `missing check: ${phrase}`)
  }
})

test('both roles are checked, in both directions', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // Outward: can this role reach the peer's database?
  assert.match(text, /connectableDatabases\(pool, 'current_user'/)
  // Inward: can the peer role reach this one? A one-directional check passes
  // while the other role still has the way in.
  assert.match(text, /connectableDatabases\(pool, `'\$\{peerRole\}'`/)
})

test('an undeterminable privilege is a failure, never a pass', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // has_database_privilege throws if the role does not exist, and "the role
  // does not exist yet" must not read as "the role cannot connect".
  assert.match(text, /treating as a failure rather than assuming/)
  // And the peer could not be worked out at all is also a failure: a check
  // that cannot be made is not a check that passed.
  assert.match(text, /the peer database could not be worked out/)
})

test('a null database ACL is a failure, because the default grants PUBLIC CONNECT', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // This is the subtle one. A null datacl is not missing information — it means
  // Postgres's default ACL applies, and that grants CONNECT to PUBLIC, which is
  // every role on the cluster including the peer.
  assert.match(text, /datacl is null, so the default ACL applies and PUBLIC HAS CONNECT/)
  assert.match(text, /revoke connect on database/)
})

test('the check is empirical as well as declarative', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // A privilege table can be read wrongly; a refused connection cannot. The
  // script takes the credential it was given, points it at the peer database,
  // and requires the connection to be refused.
  assert.match(text, /async function connectionRefused/)
  assert.match(text, /CONNECTED to \$\{peerDatabase\} with this credential/)
  // Even the probe opens read-only, so the failure case — where it connects
  // and should not have — cannot itself write anything.
  const probeSection = text.slice(text.indexOf('async function connectionRefused'))
  assert.match(probeSection, /default_transaction_read_only=on/)
})

test('sharing a host with the registrations database is a failure', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // A separate database on a shared cluster is a legitimate arrangement in
  // general. It is not the architecture NJS approved, which is a separate Neon
  // project, so the check holds the decision rather than the general principle.
  assert.match(text, /the SAME HOST as \$\{name\}/)
  assert.match(text, /The approved architecture is a separate Neon project/)
})

test('the peer database and role can be named explicitly', () => {
  const text = readFileSync(ISOLATION_SCRIPT, 'utf8')
  // The names are a proposal until Veridion provisions them, so neither is
  // hard-coded into the check itself.
  assert.match(text, /--peer-role/)
  assert.match(text, /flag\('--peer'\)/)
  assert.match(text, /njs_ticketing_preview/)
  assert.match(text, /njs_ticketing_test/)
})

// Verify the ticketing database is isolated. READ-ONLY. Writes nothing, ever.
//
//   TICKETING_DATABASE_URL=...      node --no-warnings scripts/verify-ticketing-isolation.ts
//   TICKETING_TEST_DATABASE_URL=... node --no-warnings scripts/verify-ticketing-isolation.ts --test
//
// Run this BEFORE any migration, against the real target, and again after
// provisioning changes. It answers one question with evidence rather than
// assurance: is this database used by nothing except ticketing?
//
// ===========================================================================
// WHY A SEPARATE SCRIPT RATHER THAN TRUSTING THE MIGRATION RUNNER'S CHECK
// ===========================================================================
//
// scripts/migrate-ticketing.ts performs the same `registrations` check, but it
// performs it on its way to applying a migration. Somebody reviewing isolation
// should not have to run the thing that changes the schema in order to find
// out whether it is safe to run the thing that changes the schema.
//
// This script cannot change anything. The connection itself is opened with
// `default_transaction_read_only=on`, so a write would be refused by the
// server even if a future edit to this file tried one.
//
// ===========================================================================
// WHAT IT NEVER PRINTS
// ===========================================================================
//
// No password, no connection string, no role password, and no row of guest
// data. Host and database name only. The output is meant to be pasted into a
// review or a chat, so it must be safe to paste.

import pg from 'pg'

const TEST_MODE = process.argv.includes('--test')
const VARIABLE = TEST_MODE ? 'TICKETING_TEST_DATABASE_URL' : 'TICKETING_DATABASE_URL'

/** Variables that must never hold the same value as the one under test. */
const LIVE_VARIABLES = [
  'DATABASE_URL',
  'POSTGRES_URL',
  'DATABASE_URL_UNPOOLED',
  'POSTGRES_URL_NON_POOLING',
] as const

/**
 * Tables that must NOT be here.
 *
 * `registrations` is the live First Look and Founding Guest data. Its presence
 * means this is the website's own database, which is the mistake with the worst
 * consequences and the one the variable's name cannot catch.
 */
const FOREIGN_TABLES = ['registrations'] as const

/** Tables the ticketing migrations create. Reported, not required. */
const TICKETING_TABLES = [
  'ticket_events',
  'ticket_categories',
  'ticket_orders',
  'ticket_order_lines',
  'ticket_capacity',
  'ticket_payment_events',
  'ticket_transfer_declarations',
  'ticket_transfer_verifications',
  'tickets',
  'ticket_admissions',
  'ticket_staff_accounts',
  'ticket_staff_sessions',
  'ticket_staff_audit',
] as const

interface Finding {
  ok: boolean
  label: string
  detail: string
}

const findings: Finding[] = []
function pass(label: string, detail: string) {
  findings.push({ ok: true, label, detail })
}
function fail(label: string, detail: string) {
  findings.push({ ok: false, label, detail })
}

/** Host and database only. Never the user, password or query string. */
function describe(url: string): { host: string; database: string } {
  try {
    const parsed = new URL(url)
    return { host: parsed.hostname, database: parsed.pathname.replace(/^\//, '') || '(default)' }
  } catch {
    return { host: '(unparseable)', database: '(unknown)' }
  }
}

async function main() {
  const url = process.env[VARIABLE]

  console.log('NJS ticketing — database isolation verification')
  console.log('='.repeat(62))
  console.log(`Variable under test: ${VARIABLE}`)

  if (!url) {
    console.error(`\n${VARIABLE} is not set. Nothing to verify.`)
    process.exit(1)
  }

  const target = describe(url)
  console.log(`Host:                ${target.host}`)
  console.log(`Database:            ${target.database}`)
  console.log('')

  // ── Checks that need no connection ──────────────────────────────────────
  for (const name of LIVE_VARIABLES) {
    const other = process.env[name]
    if (other && other === url) {
      fail(`distinct from ${name}`, 'IDENTICAL — this is the website’s own database')
    } else if (other) {
      fail_or_pass_same_host(name, other, url)
    } else {
      pass(`distinct from ${name}`, 'that variable is not set here')
    }
  }

  if (!TEST_MODE && process.env.TICKETING_TEST_DATABASE_URL === url) {
    fail(
      'distinct from the test database',
      'IDENTICAL — the test suite creates and drops rows and would disturb Preview',
    )
  }

  // ── Stop here if the connection string itself is already wrong ──────────
  //
  // Reported before any connection is opened. A database we have already
  // judged to be the wrong one should not be connected to at all, and a
  // connection failure must not be allowed to hide a finding we already have.
  if (findings.some((f) => !f.ok)) {
    report()
    process.exit(1)
  }

  // ── Checks that need the database ───────────────────────────────────────
  // Opened read-only at the server, so this script cannot write even if a
  // later edit to it tried to.
  const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    options: '-c default_transaction_read_only=on',
    connectionTimeoutMillis: 10_000,
  })

  try {
    const version = await pool.query<{ version: string; db: string; usr: string; ro: string }>(
      `select version() as version,
              current_database() as db,
              current_user as usr,
              current_setting('transaction_read_only') as ro`,
    )
    const row = version.rows[0]!
    console.log(`Server:              ${row.version.split(' ').slice(0, 2).join(' ')}`)
    console.log(`Connected database:  ${row.db}`)
    console.log(`Connected role:      ${row.usr}`)
    console.log('')

    if (row.ro === 'on') {
      pass('session is read-only', 'the server will refuse any write from this script')
    } else {
      fail('session is read-only', `transaction_read_only is ${row.ro}`)
    }

    if (row.db !== target.database && target.database !== '(default)') {
      fail('connected to the database named in the URL', `connected to ${row.db}`)
    } else {
      pass('connected to the database named in the URL', row.db)
    }

    // THE check. Against the database itself, not against a variable name.
    const foreign = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema not in ('pg_catalog', 'information_schema')
          and table_name = any($1::text[])`,
      [FOREIGN_TABLES as unknown as string[]],
    )
    if (foreign.rows.length > 0) {
      fail(
        'no foreign tables present',
        `FOUND: ${foreign.rows.map((r) => r.table_name).join(', ')} — this is NOT an isolated database`,
      )
    } else {
      pass('no foreign tables present', `no ${FOREIGN_TABLES.join(', ')} table here`)
    }

    // Anything at all that is not ours is worth a look, even if it is not on
    // the list above: an "empty" database with somebody else's table in it is
    // not the database that was approved.
    const all = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public' order by table_name`,
    )
    const names = all.rows.map((r) => r.table_name)
    const unexpected = names.filter((n) => (TICKETING_TABLES as readonly string[]).indexOf(n) === -1)
    if (unexpected.length > 0) {
      fail('nothing here but ticketing', `also present: ${unexpected.join(', ')}`)
    } else {
      pass(
        'nothing here but ticketing',
        names.length === 0 ? 'the database is empty' : `${names.length} ticketing tables`,
      )
    }

    const applied = (TICKETING_TABLES as readonly string[]).filter((t) => names.indexOf(t) !== -1)
    console.log(
      applied.length === 0
        ? 'Migration state:     not applied (no ticketing tables)'
        : `Migration state:     ${applied.length} of ${TICKETING_TABLES.length} ticketing tables present`,
    )

    // Other databases in the same cluster. Not a failure — a separate database
    // on a shared cluster is a legitimate arrangement — but it is the thing a
    // reviewer most wants to see, because it shows what else is nearby.
    try {
      const others = await pool.query<{ datname: string }>(
        `select datname from pg_database where datistemplate = false order by datname`,
      )
      console.log(
        `Databases on cluster: ${others.rows.map((r) => r.datname).join(', ') || '(not readable)'}`,
      )
    } catch {
      console.log('Databases on cluster: (not readable by this role, which is fine)')
    }

    // Can this role reach anything else? A role that can only connect to its
    // own database is the strongest form of the isolation this script checks.
    try {
      const reachable = await pool.query<{ datname: string }>(
        `select datname from pg_database
          where datistemplate = false
            and has_database_privilege(current_user, datname, 'CONNECT')
          order by datname`,
      )
      const connectable = reachable.rows.map((r) => r.datname)
      const beyond = connectable.filter((d) => d !== row.db && d !== 'postgres')
      if (beyond.length === 0) {
        pass('this role reaches only its own database', connectable.join(', '))
      } else {
        // Reported rather than failed: on a managed provider the owner role
        // often can, and tightening it is a recommendation (see the runbook),
        // not a blocker for a development database.
        findings.push({
          ok: true,
          label: 'this role reaches only its own database',
          detail: `ALSO REACHES: ${beyond.join(', ')} — consider REVOKE CONNECT (runbook §5)`,
        })
      }
    } catch {
      /* not readable; not a failure */
    }
  } catch (error) {
    console.error('\nCould not connect or query.')
    // The message may contain the host but never the password, because the
    // driver does not put it there. Printed because a connection failure is
    // usually a wrong host or a missing IP allowance, and that is worth seeing.
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  } finally {
    await pool.end()
  }

  // ── Report ──────────────────────────────────────────────────────────────
  if (report() > 0) process.exit(1)
  console.log('All checks passed. This database is isolated.')
  console.log('')
  console.log('This script verified isolation. It did NOT verify that the migrations')
  console.log('are correct — that is what the nineteen tests in')
  console.log('tests/ticketing-postgres.test.ts are for, and they have never been run.')
}

/** Prints every finding gathered so far and returns how many failed. */
function report(): number {
  console.log('')
  console.log('Checks')
  console.log('-'.repeat(62))
  for (const finding of findings) {
    console.log(`  ${finding.ok ? 'PASS' : 'FAIL'}  ${finding.label}`)
    console.log(`        ${finding.detail}`)
  }
  const failures = findings.filter((f) => !f.ok)
  console.log('')
  if (failures.length > 0) {
    console.error(`${failures.length} check(s) FAILED. Do not migrate this database.`)
  }
  return failures.length
}

/**
 * A different value for a live variable is a pass; the same host is worth
 * saying out loud, because a separate database on a shared cluster is
 * legitimate but is not what "a separate Neon project" means.
 */
function fail_or_pass_same_host(name: string, other: string, url: string) {
  const a = describe(other)
  const b = describe(url)
  if (a.host === b.host) {
    findings.push({
      ok: true,
      label: `distinct from ${name}`,
      detail: `different database, but the SAME HOST as ${name} (${b.host}). Legitimate, but not a separate project`,
    })
    return
  }
  pass(`distinct from ${name}`, `different host and database from ${name}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

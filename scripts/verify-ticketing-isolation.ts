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

/**
 * The two ticketing databases, and the role that owns each.
 *
 * Held here so the check can be explicit about BOTH roles rather than only the
 * one it happens to be connected as. Overridable, because the names are a
 * proposal until Veridion provisions them:
 *
 *   --peer <database>  --peer-role <role>
 */
const PROPOSED = {
  njs_ticketing_preview: 'njs_ticketing_preview',
  njs_ticketing_test: 'njs_ticketing_test',
} as const

function flag(name: string): string | null {
  const index = process.argv.indexOf(name)
  if (index === -1) return null
  const value = process.argv[index + 1]
  return value && !value.startsWith('--') ? value : null
}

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
      compareWithLiveVariable(name, other, url)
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

    // ── Role permissions ──────────────────────────────────────────────────
    //
    // These are HARD FAILURES, not notes. A role that can reach the other
    // ticketing database, or any other application's database, is not
    // isolated — it is one mistyped connection string away from writing to
    // somewhere it has no business in, and the mistake would not be visible
    // until something had already gone into the wrong place.
    //
    // Checked for BOTH roles explicitly, in both directions, rather than for
    // whichever one this script happens to be connected as. A one-directional
    // check passes while the other role still has the way in.

    const peerDatabase = resolvePeerDatabase(row.db)
    const peerRole = flag('--peer-role') ?? peerDatabase

    const databases = await pool.query<{ datname: string; datacl: string[] | null }>(
      `select datname, datacl::text[] as datacl
         from pg_database
        where datistemplate = false
        order by datname`,
    )
    const everyDatabase = databases.rows.map((r) => r.datname)
    console.log(`Databases on cluster: ${everyDatabase.join(', ') || '(not readable)'}`)
    console.log(
      `Peer ticketing db:    ${peerDatabase ?? '(unknown — pass --peer)'}` +
        (peerDatabase ? `   peer role: ${peerRole}` : ''),
    )
    console.log('')

    // 1. PUBLIC must not hold CONNECT on this database.
    //
    // A null datacl means the DEFAULT ACL applies, and Postgres's default
    // grants CONNECT to PUBLIC — which is every role on the cluster, including
    // the peer one. So null is a failure, not an absence of information.
    const self = databases.rows.find((r) => r.datname === row.db)
    const selfAcl = self?.datacl ?? null
    if (selfAcl === null) {
      fail(
        'PUBLIC cannot connect to this database',
        'datacl is null, so the default ACL applies and PUBLIC HAS CONNECT. ' +
          `Run: revoke connect on database ${row.db} from public;`,
      )
    } else if (selfAcl.some((entry) => /^=[^/]*c/.test(entry))) {
      fail(
        'PUBLIC cannot connect to this database',
        `PUBLIC holds CONNECT: ${selfAcl.filter((e) => e.startsWith('=')).join(' ')}. ` +
          `Run: revoke connect on database ${row.db} from public;`,
      )
    } else {
      pass('PUBLIC cannot connect to this database', `datacl: ${selfAcl.join(' ')}`)
    }

    // 2. This role must not reach any database but its own.
    const reachable = await connectableDatabases(pool, 'current_user', everyDatabase)
    if (reachable === null) {
      fail(
        'this role reaches only its own database',
        'could not determine CONNECT privileges — treating as a failure rather than assuming',
      )
    } else {
      const beyond = reachable.filter((d) => d !== row.db)
      if (beyond.length === 0) {
        pass('this role reaches only its own database', row.db)
      } else {
        fail(
          'this role reaches only its own database',
          `${row.usr} ALSO REACHES: ${beyond.join(', ')}. ` +
            beyond.map((d) => `revoke connect on database ${d} from ${row.usr};`).join(' '),
        )
      }
    }

    // 3. The peer role must not reach this database.
    if (!peerDatabase) {
      fail(
        'the peer ticketing role cannot connect here',
        'the peer database could not be worked out from this database’s name. ' +
          'Pass --peer <database> --peer-role <role> so both roles can be checked.',
      )
    } else {
      const peerReach = await connectableDatabases(pool, `'${peerRole}'`, [row.db])
      if (peerReach === null) {
        fail(
          'the peer ticketing role cannot connect here',
          `could not determine whether ${peerRole} has CONNECT on ${row.db} ` +
            '(the role may not exist yet) — treating as a failure rather than assuming',
        )
      } else if (peerReach.length > 0) {
        fail(
          'the peer ticketing role cannot connect here',
          `${peerRole} HAS CONNECT on ${row.db}. ` +
            `Run: revoke connect on database ${row.db} from ${peerRole};`,
        )
      } else {
        pass('the peer ticketing role cannot connect here', `${peerRole} has no CONNECT on ${row.db}`)
      }
    }

    // 4. And the empirical version of check 2, which is the one that cannot be
    //    argued with: take this credential, point it at the peer database, and
    //    the connection must be REFUSED.
    if (peerDatabase && everyDatabase.indexOf(peerDatabase) !== -1) {
      const refused = await connectionRefused(url, peerDatabase)
      if (refused.refused) {
        pass(
          'this credential cannot open the peer database',
          `connection to ${peerDatabase} refused: ${refused.reason}`,
        )
      } else {
        fail(
          'this credential cannot open the peer database',
          `CONNECTED to ${peerDatabase} with this credential. The two databases are ` +
            'not isolated from each other.',
        )
      }
    } else if (peerDatabase) {
      pass(
        'this credential cannot open the peer database',
        `${peerDatabase} does not exist on this cluster yet`,
      )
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

/**
 * The other ticketing database, worked out from this one's name.
 *
 * Returns null where the connected database is neither of the two proposed
 * names, in which case the caller FAILS rather than skipping the check: not
 * knowing who the peer is means the check cannot be made, and a check that
 * cannot be made is not a check that passed.
 */
function resolvePeerDatabase(connected: string): string | null {
  const override = flag('--peer')
  if (override) return override
  const names = Object.keys(PROPOSED)
  if (names.indexOf(connected) === -1) return null
  return names.find((name) => name !== connected) ?? null
}

/**
 * Which of `candidates` the given role holds CONNECT on.
 *
 * `role` is interpolated as SQL — either the literal `current_user` or a
 * quoted role name built here from our own constant or a command-line flag,
 * never from the database. Returns null where the answer could not be
 * determined, which every caller treats as a failure: has_database_privilege
 * throws if the role does not exist, and "the role does not exist yet" must
 * not read as "the role cannot connect".
 */
async function connectableDatabases(
  pool: pg.Pool,
  role: string,
  candidates: string[],
): Promise<string[] | null> {
  if (candidates.length === 0) return []
  try {
    const result = await pool.query<{ datname: string }>(
      `select datname from pg_database
        where datname = any($1::text[])
          and has_database_privilege(${role}, datname, 'CONNECT')
        order by datname`,
      [candidates],
    )
    return result.rows.map((r) => r.datname)
  } catch {
    return null
  }
}

/**
 * Tries to open `database` with the credential in `url`, and reports whether
 * it was refused.
 *
 * The empirical check. A privilege table can be read wrongly; an actual
 * refused connection cannot. Deliberately short-timed, because a hanging
 * attempt here would make the script look broken when the answer is simply
 * that the other database is unreachable, which is the result we want.
 *
 * It opens a read-only session too, so that in the failure case — where the
 * connection succeeds and should not have — nothing can be written by it.
 */
async function connectionRefused(
  url: string,
  database: string,
): Promise<{ refused: boolean; reason: string }> {
  let peerUrl: string
  try {
    const parsed = new URL(url)
    parsed.pathname = `/${database}`
    peerUrl = parsed.toString()
  } catch {
    return { refused: true, reason: 'the connection string could not be rewritten' }
  }

  const probe = new pg.Pool({
    connectionString: peerUrl,
    max: 1,
    options: '-c default_transaction_read_only=on',
    connectionTimeoutMillis: 8_000,
  })
  try {
    await probe.query('select 1')
    return { refused: false, reason: 'the connection succeeded' }
  } catch (error) {
    const code =
      error && typeof error === 'object' && 'code' in error
        ? String((error as { code?: unknown }).code)
        : null
    // 42501 insufficient_privilege, 3D000 database does not exist,
    // 28000/28P01 authentication. All of them are refusals.
    return { refused: true, reason: code ?? 'refused' }
  } finally {
    await probe.end().catch(() => {})
  }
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
 * A different value for a live variable is a pass. The SAME HOST is a failure.
 *
 * It was previously a note, on the reasoning that a separate database on a
 * shared cluster is a legitimate arrangement. In general it is — but the
 * architecture NJS approved is a separate Neon PROJECT, and a ticketing
 * database on the same host as the registrations database is not that,
 * whatever the connection string says. So this check now holds the approved
 * decision rather than a general principle.
 */
function compareWithLiveVariable(name: string, other: string, url: string) {
  const a = describe(other)
  const b = describe(url)
  if (a.host === b.host) {
    fail(
      `distinct from ${name}`,
      `a different database but the SAME HOST as ${name} (${b.host}). ` +
        'The approved architecture is a separate Neon project, so this is not isolated as agreed.',
    )
    return
  }
  pass(`distinct from ${name}`, `different host and database from ${name}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

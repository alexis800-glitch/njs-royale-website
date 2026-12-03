// Apply the ticketing schema to the ISOLATED ticketing database.
//
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/migrate-ticketing.ts
//        → dry run. Prints the target and what would be applied. Changes nothing.
//
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/migrate-ticketing.ts --apply
//        → applies 001 then 002, each in its own transaction.
//
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/migrate-ticketing.ts --rollback --confirm <database>
//        → DESTRUCTIVE. Drops every ticketing table.
//
// ===========================================================================
// WHY THE DEFAULT IS A DRY RUN
// ===========================================================================
//
// scripts/migrate.mjs, which migrates registrations, applies by default and has
// --dry-run as the opt-in. That was a reasonable choice for one idempotent
// CREATE TABLE. This script applies two migrations to a database that will hold
// money records, so the safe direction is reversed: you have to ask for it.
//
// ===========================================================================
// WHAT IT REFUSES TO DO
// ===========================================================================
//
//   - run against DATABASE_URL, POSTGRES_URL or their unpooled relatives. It
//     reads TICKETING_DATABASE_URL and nothing else, and refuses if that value
//     matches one of the others.
//   - run if the target database contains a `registrations` table, which would
//     mean it is the website's own database rather than an isolated one.
//   - roll back without --confirm naming the target database exactly, typed by
//     hand, so that a rollback cannot be the result of a recalled command.
//
// The connection string is read from the environment and never from an
// argument, so a credential cannot end up in shell history or a process listing.

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const here = dirname(fileURLToPath(import.meta.url))
const MIGRATIONS = [
  join(here, '..', 'lib', 'ticketing', 'migrations', '001_ticketing.sql'),
  join(here, '..', 'lib', 'ticketing', 'migrations', '002_staff_accounts.sql'),
]
const ROLLBACK = join(here, '..', 'lib', 'ticketing', 'migrations', 'rollback_ticketing.sql')

const url = process.env.TICKETING_DATABASE_URL
if (!url) {
  console.error('No TICKETING_DATABASE_URL in the environment.')
  console.error('Ticketing has its own database. It does NOT read DATABASE_URL.')
  process.exit(1)
}

for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING']) {
  if (process.env[name] && process.env[name] === url) {
    console.error(`Refusing to run: TICKETING_DATABASE_URL is the same as ${name}.`)
    console.error('The ticketing schema must not be applied to the registrations database.')
    process.exit(1)
  }
}

/** Host and database only — never the user, password or query string. */
function describeTarget(value: string): { host: string; database: string } {
  try {
    const parsed = new URL(value)
    return { host: parsed.hostname, database: parsed.pathname.replace(/^\//, '') || '(default)' }
  } catch {
    return { host: '(unparseable)', database: '(unknown)' }
  }
}

const target = describeTarget(url)
const apply = process.argv.includes('--apply')
const rollback = process.argv.includes('--rollback')
const confirmIndex = process.argv.indexOf('--confirm')
const confirmed = confirmIndex === -1 ? null : process.argv[confirmIndex + 1]

console.log(`Target host:     ${target.host}`)
console.log(`Target database: ${target.database}`)
console.log('')

/** Printed without a stack trace, and never with a credential in it. */
function reportConnectionFailure(error: unknown): never {
  const code = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code)
    : null
  const message = error instanceof Error ? error.message : String(error)

  console.error('Could not connect to the target database.')
  console.error(`  ${message}`)
  if (code) console.error(`  code: ${code}`)
  console.error('')
  // The three failures that actually happen, in the order they happen.
  if (code === 'ENOTFOUND') {
    console.error('The host does not resolve. Check the connection string’s host.')
  } else if (code === '28P01') {
    console.error('The host answered and refused the credential. Right database, wrong role or password.')
  } else if (code === '3D000') {
    console.error('The host and role are right, but that database does not exist yet.')
  }
  console.error('Nothing was applied.')
  process.exit(1)
}

async function main() {
  // Checked BEFORE connecting: an operator who forgets --confirm should be
  // told so immediately, not after a connection attempt that may itself fail
  // and hide the real problem.
  if (rollback && confirmed !== target.database) {
    console.error('REFUSING: --rollback needs --confirm <database> naming the target exactly.')
    console.error(`Expected: --confirm ${target.database}`)
    console.error('')
    console.error('This drops every ticketing table and cannot be undone. If a guest has')
    console.error('bought a ticket against this database, do not run it at all — that is')
    console.error('not a rollback, it is data destruction.')
    process.exit(1)
  }

  const pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: 15_000 })
  try {
    // ── The isolation check ─────────────────────────────────────────────────
    // A `registrations` table here means this is the website's own database.
    // That is the mistake with the worst consequences, so it is checked against
    // the database itself rather than inferred from the variable's name.
    let registrations: { rows: { exists: boolean }[] }
    try {
      registrations = await pool.query<{ exists: boolean }>(
        `select exists (
           select 1 from information_schema.tables
            where table_schema = 'public' and table_name = 'registrations'
         ) as exists`,
      )
    } catch (error) {
      reportConnectionFailure(error)
    }
    if (registrations.rows[0]?.exists) {
      console.error('REFUSING: this database contains a `registrations` table.')
      console.error('That means it is the website’s own database, not an isolated')
      console.error('ticketing database. See docs/ticketing-database-plan.md.')
      process.exit(1)
    }
    console.log('Isolation check: no `registrations` table here. Good.')

    // ── What is already applied ─────────────────────────────────────────────
    const existing = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public'
          and (table_name like 'ticket%' or table_name = 'tickets')
        order by table_name`,
    )
    console.log(
      existing.rows.length === 0
        ? 'Existing ticketing tables: none.'
        : `Existing ticketing tables: ${existing.rows.map((r) => r.table_name).join(', ')}`,
    )
    console.log('')

    if (rollback) {
      // The confirmation was checked before the connection was opened.
      console.log('ROLLBACK: dropping every ticketing table.')
      await pool.query(readFileSync(ROLLBACK, 'utf8'))
      console.log('Done. Every ticketing table has been dropped.')
      return
    }

    if (!apply) {
      console.log('Would apply, in order:')
      for (const path of MIGRATIONS) console.log(`  ${path.split('/').slice(-1)[0]}`)
      console.log('')
      console.log('Dry run: nothing was applied. Pass --apply to apply.')
      return
    }

    for (const path of MIGRATIONS) {
      const name = path.split('/').slice(-1)[0]
      const sql = readFileSync(path, 'utf8')
      const client = await pool.connect()
      try {
        // One transaction per migration. Postgres has transactional DDL, so a
        // migration that fails half way leaves the schema exactly as it was
        // rather than in a state nobody has a name for.
        await client.query('begin')
        await client.query(sql)
        await client.query('commit')
        console.log(`Applied ${name}`)
      } catch (error) {
        await client.query('rollback').catch(() => {})
        console.error(`FAILED ${name}: nothing from it was applied.`)
        throw error
      } finally {
        client.release()
      }
    }

    const after = await pool.query<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = 'public'
          and (table_name like 'ticket%' or table_name = 'tickets')
        order by table_name`,
    )
    console.log('')
    console.log(`Tables now present: ${after.rows.map((r) => r.table_name).join(', ')}`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

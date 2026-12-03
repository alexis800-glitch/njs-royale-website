// Provision and manage named ticketing staff accounts — D7.
//
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts list
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts create <username> <role> "<Display Name>"
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts reset  <username>
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts suspend <username>
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts reinstate <username>
//   TICKETING_DATABASE_URL=... node --no-warnings scripts/ticketing-staff.ts audit <username>
//
// ===========================================================================
// WHY THE PASSPHRASE IS GENERATED HERE AND PRINTED ONCE
// ===========================================================================
//
// It is never accepted as an argument, so it cannot end up in shell history, in
// a process listing, or in the terminal scrollback of whoever ran the command
// before. It is generated, printed once, stored only as an scrypt hash, and is
// not recoverable afterwards. A forgotten passphrase is RESET, never retrieved.
//
// Five words from a small list, which is both easier to read out over the
// telephone to a supervisor at a gate and stronger than the eight-character
// mixture somebody would otherwise choose.
//
// ===========================================================================
// WHAT THIS SCRIPT WILL NOT DO
// ===========================================================================
//
// It will not run against the registrations database: TICKETING_DATABASE_URL is
// the only variable it reads, and it refuses if that value matches DATABASE_URL
// or any of its relatives. It creates no tables; migrations/002_staff_accounts.sql
// is applied deliberately, by a person, with approval.

import { randomInt, randomUUID } from 'node:crypto'
import pg from 'pg'
import { ROLES, type Role } from '../lib/ticketing/roles.ts'
import {
  hashPassphrase,
  isValidUsername,
  normaliseUsername,
  type StaffStatus,
} from '../lib/ticketing/staff.ts'
import { createPostgresStaffDirectory } from '../lib/ticketing/staffDirectoryPostgres.ts'

// A deliberately small, unambiguous word list: no homophones, nothing that
// sounds like another entry when read aloud at a noisy entrance.
const WORDS = [
  'anchor', 'beacon', 'canvas', 'dolphin', 'ember', 'falcon', 'granite', 'harbour',
  'island', 'jasmine', 'kestrel', 'lantern', 'marble', 'nutmeg', 'obsidian', 'palm',
  'quartz', 'ripple', 'saffron', 'tamarind', 'umbrella', 'velvet', 'walnut', 'yarrow',
  'almond', 'basalt', 'cobalt', 'driftwood', 'eucalypt', 'flamingo', 'ginger', 'hibiscus',
]

function generatePassphrase(): string {
  const parts: string[] = []
  for (let i = 0; i < 5; i++) parts.push(WORDS[randomInt(WORDS.length)]!)
  return parts.join('-')
}

function connectionString(): string {
  const url = process.env.TICKETING_DATABASE_URL
  if (!url) {
    console.error('No TICKETING_DATABASE_URL in the environment.')
    process.exit(1)
  }
  for (const name of ['DATABASE_URL', 'POSTGRES_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL_NON_POOLING']) {
    if (process.env[name] && process.env[name] === url) {
      console.error(
        `Refusing to run: TICKETING_DATABASE_URL is the same as ${name}.\n` +
          'Ticketing must have its own database, separate from the registrations data.',
      )
      process.exit(1)
    }
  }
  return url
}

/** Host and database only — never the user, password or query string. */
function describeTarget(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.hostname} / ${parsed.pathname.replace(/^\//, '') || '(default)'}`
  } catch {
    return '(unparseable)'
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const url = connectionString()
  console.log(`Target: ${describeTarget(url)}\n`)

  const pool = new pg.Pool({ connectionString: url, max: 2 })
  const directory = createPostgresStaffDirectory(pool)
  const now = new Date().toISOString()

  try {
    switch (command) {
      case 'list': {
        const accounts = await directory.listAccounts()
        if (accounts.length === 0) {
          console.log('No staff accounts exist.')
          console.log(
            '\nWhile none exist, NAMED_STAFF_ACCOUNTS_REQUIRED must stay false in\n' +
              'lib/ticketing/config.ts, or nobody can reach the dashboard at all.',
          )
          break
        }
        for (const account of accounts) {
          const lock = account.lockedUntil && account.lockedUntil > now ? ' LOCKED' : ''
          console.log(
            `${account.username.padEnd(20)} ${account.role.padEnd(16)} ${account.status.padEnd(10)}` +
              ` last sign-in ${account.lastSignInAt ?? 'never'}${lock}`,
          )
        }
        break
      }

      case 'create': {
        const username = normaliseUsername(args[0])
        const role = args[1] as Role
        const displayName = (args[2] ?? '').trim()
        if (!isValidUsername(username)) {
          console.error('Usage: create <username> <role> "<Display Name>"')
          console.error('A username is lowercase letters, digits, dot, dash or underscore.')
          process.exit(1)
        }
        if (ROLES.indexOf(role) === -1) {
          console.error(`Unknown role. One of: ${ROLES.join(', ')}`)
          process.exit(1)
        }
        if (!displayName) {
          console.error('A display name is required: it is what appears in the audit trail.')
          process.exit(1)
        }

        const passphrase = generatePassphrase()
        const hashed = hashPassphrase(passphrase)
        if (!hashed.ok) {
          console.error(hashed.error.message)
          process.exit(1)
        }

        const created = await directory.createAccount({
          id: randomUUID(),
          username,
          displayName,
          role,
          passphraseHash: hashed.value,
          createdAt: now,
        })
        if (!created.ok) {
          console.error(created.error.message)
          process.exit(1)
        }
        await directory.appendAudit({
          id: randomUUID(),
          accountId: created.value.id,
          username,
          action: 'account-created',
          at: now,
          detail: `role ${role}`,
        })

        console.log(`Created ${username} (${role}) for ${displayName}.\n`)
        console.log(`  Passphrase: ${passphrase}`)
        console.log(
          '\nThis is shown ONCE and is not recoverable. Give it to that person\n' +
            'directly, and to nobody else. If it is lost, run `reset`.',
        )
        break
      }

      case 'reset': {
        const username = normaliseUsername(args[0])
        const account = await directory.findByUsername(username)
        if (!account) {
          console.error(`No account called ${username}.`)
          process.exit(1)
        }
        const passphrase = generatePassphrase()
        const hashed = hashPassphrase(passphrase)
        if (!hashed.ok) {
          console.error(hashed.error.message)
          process.exit(1)
        }
        // setPassphraseHash revokes every live session in the same transaction:
        // the person whose credential was compromised must not keep a working
        // session through the reset meant to stop them.
        await directory.setPassphraseHash(account.id, hashed.value, now)
        await directory.appendAudit({
          id: randomUUID(),
          accountId: account.id,
          username,
          action: 'passphrase-changed',
          at: now,
          detail: 'reset by administrator',
        })
        console.log(`Reset ${username}. Every session for that account is now revoked.\n`)
        console.log(`  Passphrase: ${passphrase}`)
        console.log('\nShown ONCE.')
        break
      }

      case 'suspend':
      case 'reinstate': {
        const username = normaliseUsername(args[0])
        const account = await directory.findByUsername(username)
        if (!account) {
          console.error(`No account called ${username}.`)
          process.exit(1)
        }
        const status: StaffStatus = command === 'suspend' ? 'suspended' : 'active'
        await directory.setStatus(account.id, status, now)
        await directory.appendAudit({
          id: randomUUID(),
          accountId: account.id,
          username,
          action: command === 'suspend' ? 'account-suspended' : 'account-reinstated',
          at: now,
          detail: null,
        })
        console.log(
          command === 'suspend'
            ? `Suspended ${username}. Their current session is revoked, so this takes effect` +
                ' on the device in their hand, not when it expires.'
            : `Reinstated ${username}. They must sign in again.`,
        )
        break
      }

      case 'audit': {
        const username = normaliseUsername(args[0])
        const account = await directory.findByUsername(username)
        if (!account) {
          console.error(`No account called ${username}.`)
          process.exit(1)
        }
        const entries = await directory.auditFor(account.id)
        if (entries.length === 0) {
          console.log(`Nothing recorded for ${username}.`)
          break
        }
        for (const entry of entries) {
          console.log(`${entry.at}  ${entry.action.padEnd(20)} ${entry.detail ?? ''}`)
        }
        break
      }

      default:
        console.error('Commands: list, create, reset, suspend, reinstate, audit')
        console.error('See the header of this file for usage.')
        process.exit(1)
    }
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

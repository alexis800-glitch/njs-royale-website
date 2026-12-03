// The durable staff directory. Postgres.
//
// Why this and not the in-memory one for a real event: a session has to outlive
// a cold start and be visible to every instance. Under the in-memory directory
// a member of entrance staff would be signed in on one request and signed out
// on the next, because the two requests landed on different instances — and
// suspending somebody mid-event would take effect on whichever instance
// happened to serve the next scan. Those are the same structural reasons the
// ticketing store needs Postgres.
//
// Tables are in migrations/002_staff_accounts.sql, which is PROPOSED and NOT
// APPLIED.
//
// Nothing here reads or writes a passphrase in the clear. `passphraseHashFor`
// returns the stored scrypt string, which is deliberately kept out of
// StaffAccount so that an account cannot be serialised into a response with its
// credential attached.

import type { Pool } from 'pg'
import { fail, ok, type Result } from './types.ts'
import type { Role } from './roles.ts'
import {
  isValidUsername,
  type CreateStaffAccountInput,
  type StaffAccount,
  type StaffAuditAction,
  type StaffAuditEntry,
  type StaffDirectory,
  type StaffSession,
  type StaffStatus,
} from './staff.ts'

interface AccountRow {
  id: string
  username: string
  display_name: string
  role: string
  status: string
  created_at: Date
  last_sign_in_at: Date | null
  failed_attempts: number
  locked_until: Date | null
}

interface SessionRow {
  token_hash: string
  account_id: string
  created_at: Date
  expires_at: Date
  revoked_at: Date | null
  device_label: string | null
}

interface AuditRow {
  id: string
  account_id: string | null
  username: string
  action: string
  at: Date
  detail: string | null
}

function toAccount(row: AccountRow): StaffAccount {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role as Role,
    status: row.status as StaffStatus,
    createdAt: row.created_at.toISOString(),
    lastSignInAt: row.last_sign_in_at === null ? null : row.last_sign_in_at.toISOString(),
    failedAttempts: row.failed_attempts,
    lockedUntil: row.locked_until === null ? null : row.locked_until.toISOString(),
  }
}

function toSession(row: SessionRow): StaffSession {
  return {
    tokenHash: row.token_hash,
    accountId: row.account_id,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    revokedAt: row.revoked_at === null ? null : row.revoked_at.toISOString(),
    deviceLabel: row.device_label,
  }
}

function toAudit(row: AuditRow): StaffAuditEntry {
  return {
    id: row.id,
    accountId: row.account_id,
    username: row.username,
    action: row.action as StaffAuditAction,
    at: row.at.toISOString(),
    detail: row.detail,
  }
}

const UNIQUE_VIOLATION = '23505'

export function createPostgresStaffDirectory(pool: Pool): StaffDirectory {
  return {
    async createAccount(input: CreateStaffAccountInput): Promise<Result<StaffAccount>> {
      if (!isValidUsername(input.username)) {
        return fail('INVALID_GUEST_DETAILS', 'That username is not in an acceptable form.')
      }
      try {
        const result = await pool.query<AccountRow>(
          `insert into ticket_staff_accounts
             (id, username, display_name, role, status, passphrase_hash, created_at)
           values ($1,$2,$3,$4,'active',$5,$6)
           returning *`,
          [input.id, input.username, input.displayName, input.role, input.passphraseHash, input.createdAt],
        )
        return ok(toAccount(result.rows[0]!))
      } catch (error) {
        if (error && typeof error === 'object' && (error as { code?: string }).code === UNIQUE_VIOLATION) {
          return fail('NOT_PERMITTED', 'An account with that username already exists.')
        }
        throw error
      }
    },

    async findByUsername(username: string): Promise<StaffAccount | null> {
      const result = await pool.query<AccountRow>(
        `select * from ticket_staff_accounts where username = $1`,
        [username],
      )
      const row = result.rows[0]
      return row ? toAccount(row) : null
    },

    async findById(id: string): Promise<StaffAccount | null> {
      const result = await pool.query<AccountRow>(
        `select * from ticket_staff_accounts where id = $1`,
        [id],
      )
      const row = result.rows[0]
      return row ? toAccount(row) : null
    },

    async listAccounts(): Promise<StaffAccount[]> {
      const result = await pool.query<AccountRow>(
        `select * from ticket_staff_accounts order by username`,
      )
      return result.rows.map(toAccount)
    },

    async passphraseHashFor(accountId: string): Promise<string | null> {
      const result = await pool.query<{ passphrase_hash: string }>(
        `select passphrase_hash from ticket_staff_accounts where id = $1`,
        [accountId],
      )
      return result.rows[0]?.passphrase_hash ?? null
    },

    async setPassphraseHash(accountId: string, hash: string, at: string): Promise<void> {
      // Changing a passphrase revokes every live session for that account in
      // the same transaction. Otherwise the person whose credential was
      // compromised — the reason it is being changed — keeps a working session.
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(
          `update ticket_staff_accounts
              set passphrase_hash = $2, failed_attempts = 0, locked_until = null
            where id = $1`,
          [accountId, hash],
        )
        await client.query(
          `update ticket_staff_sessions set revoked_at = $2
            where account_id = $1 and revoked_at is null`,
          [accountId, at],
        )
        await client.query('commit')
      } catch (error) {
        try {
          await client.query('rollback')
        } catch {
          /* already lost */
        }
        throw error
      } finally {
        client.release()
      }
    },

    async setStatus(accountId: string, status: StaffStatus, at: string): Promise<void> {
      const client = await pool.connect()
      try {
        await client.query('begin')
        await client.query(`update ticket_staff_accounts set status = $2 where id = $1`, [
          accountId,
          status,
        ])
        if (status !== 'active') {
          // Suspension has to take effect on the session they are holding now,
          // not when it expires. Revoking in the same transaction is what makes
          // "stop that person scanning" an instruction rather than a request.
          await client.query(
            `update ticket_staff_sessions set revoked_at = $2
              where account_id = $1 and revoked_at is null`,
            [accountId, at],
          )
        }
        await client.query('commit')
      } catch (error) {
        try {
          await client.query('rollback')
        } catch {
          /* already lost */
        }
        throw error
      } finally {
        client.release()
      }
    },

    async recordSignIn(accountId: string, at: string): Promise<void> {
      await pool.query(
        `update ticket_staff_accounts
            set last_sign_in_at = $2, failed_attempts = 0, locked_until = null
          where id = $1`,
        [accountId, at],
      )
    },

    async recordFailure(
      accountId: string,
      _at: string,
      lockUntil: string | null,
    ): Promise<StaffAccount | null> {
      // Incremented in the database rather than read-modify-written here, so
      // several simultaneous guesses all count.
      const result = await pool.query<AccountRow>(
        `update ticket_staff_accounts
            set failed_attempts = failed_attempts + 1,
                locked_until = coalesce($2, locked_until)
          where id = $1
          returning *`,
        [accountId, lockUntil],
      )
      const row = result.rows[0]
      return row ? toAccount(row) : null
    },

    async createSession(session: StaffSession): Promise<void> {
      await pool.query(
        `insert into ticket_staff_sessions
           (token_hash, account_id, created_at, expires_at, revoked_at, device_label)
         values ($1,$2,$3,$4,$5,$6)`,
        [
          session.tokenHash,
          session.accountId,
          session.createdAt,
          session.expiresAt,
          session.revokedAt,
          session.deviceLabel,
        ],
      )
    },

    async findSession(tokenHash: string): Promise<StaffSession | null> {
      const result = await pool.query<SessionRow>(
        `select * from ticket_staff_sessions where token_hash = $1`,
        [tokenHash],
      )
      const row = result.rows[0]
      return row ? toSession(row) : null
    },

    async revokeSession(tokenHash: string, at: string): Promise<void> {
      await pool.query(
        `update ticket_staff_sessions set revoked_at = $2
          where token_hash = $1 and revoked_at is null`,
        [tokenHash, at],
      )
    },

    async revokeAllSessions(accountId: string, at: string): Promise<number> {
      const result = await pool.query(
        `update ticket_staff_sessions set revoked_at = $2
          where account_id = $1 and revoked_at is null`,
        [accountId, at],
      )
      return result.rowCount ?? 0
    },

    async appendAudit(entry: StaffAuditEntry): Promise<void> {
      await pool.query(
        `insert into ticket_staff_audit (id, account_id, username, action, at, detail)
         values ($1,$2,$3,$4,$5,$6)`,
        [entry.id, entry.accountId, entry.username, entry.action, entry.at, entry.detail],
      )
    },

    async auditFor(accountId: string): Promise<StaffAuditEntry[]> {
      const result = await pool.query<AuditRow>(
        `select * from ticket_staff_audit where account_id = $1 order by at, id`,
        [accountId],
      )
      return result.rows.map(toAudit)
    },
  }
}

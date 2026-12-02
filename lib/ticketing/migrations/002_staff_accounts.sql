-- NJS Royale — named staff accounts (D7).
--
-- ===========================================================================
-- STATUS: PROPOSED. NOT APPLIED TO ANY DATABASE.
-- ===========================================================================
--
-- Run AFTER 001_ticketing.sql, against the same database, with the DIRECT
-- (unpooled) connection string. Safe to re-run.
--
-- Applying it needs NJS approval. See docs/ticketing-database-plan.md, which is
-- the document being put forward for that approval, and
-- docs/ticketing-staff-accounts.md for what these tables are for.
--
-- ===========================================================================
-- WHY
-- ===========================================================================
--
-- The preview authenticates staff with one shared secret per role. That cannot
-- name a person, cannot be revoked for one person, and leaks by design because
-- sharing is how it is used. Every admission is currently recorded against
-- "entrance", so "who let this ticket in" has no answer.
--
-- These tables give one account per person, a session that can be revoked, and
-- an audit trail that survives the event.
--
-- ===========================================================================
-- PERSONAL DATA
-- ===========================================================================
--
-- A staff account holds a username and a display name — work identity, not
-- personal contact details. There is deliberately no email, telephone number or
-- address column: NJS's HR records are the place for those, and duplicating
-- them here would create a second copy to keep correct and to protect.
--
-- passphrase_hash holds an scrypt digest with its parameters and salt. No
-- passphrase is ever stored, logged, or recoverable. A forgotten passphrase is
-- RESET by a Ticketing Administrator, never retrieved.
--
-- ticket_staff_sessions holds only the SHA-256 of a bearer token. A stolen
-- copy of this table yields no working sessions.

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------

create table if not exists ticket_staff_accounts (
  id               uuid        primary key default gen_random_uuid(),

  -- What they type to sign in. Lowercase, unique.
  username         text        not null unique
                               check (username ~ '^[a-z0-9][a-z0-9._-]{1,30}[a-z0-9]$'),
  -- How they appear on screen and in an audit trail.
  display_name     text        not null check (length(trim(display_name)) > 0),

  -- EXACTLY ONE role, not a list. A person who genuinely needs two gets two
  -- accounts, so every action is attributable to the role it was taken under.
  -- The one combination NJS will be tempted by -- a supervisor who both
  -- verifies transfers and scans at the gate -- is precisely the one where
  -- that distinction matters.
  role             text        not null
                               check (role in ('ticketing-admin','finance','entrance','management')),

  status           text        not null default 'active'
                               check (status in ('active','suspended')),

  -- scrypt$N$r$p$salt$hash. Parameters travel with the hash so they can be
  -- raised later without invalidating existing accounts.
  passphrase_hash  text        not null,

  created_at       timestamptz not null default now(),
  last_sign_in_at  timestamptz,

  -- Consecutive failures since the last success, and the lock they trigger.
  -- Incremented in SQL rather than read-modify-written in the application, so
  -- several simultaneous guesses all count.
  failed_attempts  smallint    not null default 0 check (failed_attempts >= 0),
  locked_until     timestamptz
);

create index if not exists ticket_staff_accounts_role_idx on ticket_staff_accounts (role, status);

-- ---------------------------------------------------------------------------
-- Sessions
-- ---------------------------------------------------------------------------
--
-- A session is the answer to "is this person here now", separate from "who are
-- they". Keeping them apart is what makes revocation possible: suspending an
-- account revokes its sessions in the same transaction, so "stop that person
-- scanning" takes effect on the device in their hand rather than whenever the
-- session happens to expire.

create table if not exists ticket_staff_sessions (
  -- SHA-256 of the bearer token, hex. The token itself is returned once, to the
  -- client that signed in, and is never stored anywhere.
  token_hash    text        primary key,
  account_id    uuid        not null references ticket_staff_accounts (id) on delete cascade,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  revoked_at    timestamptz,
  -- A short label for the device, for the audit trail. Never an IP address:
  -- an IP identifies a network, not a person, and storing it would add
  -- personal data without adding accountability.
  device_label  text
);

create index if not exists ticket_staff_sessions_account_idx
  on ticket_staff_sessions (account_id, revoked_at);
-- For the expired-session sweep.
create index if not exists ticket_staff_sessions_expiry_idx on ticket_staff_sessions (expires_at);

-- ---------------------------------------------------------------------------
-- Audit
-- ---------------------------------------------------------------------------
--
-- Append-only. Never updated, never deleted.
--
-- `username` is stored as presented, including for a failed sign-in against a
-- name that does not exist -- which is the entry that shows somebody guessing.
-- account_id is therefore nullable, and the username column is not a foreign
-- key: an account deleted later must not erase the record of what was done
-- while it existed.

create table if not exists ticket_staff_audit (
  id          uuid        primary key default gen_random_uuid(),
  account_id  uuid        references ticket_staff_accounts (id) on delete set null,
  username    text        not null,
  action      text        not null
                          check (action in ('sign-in','sign-in-failed','sign-out',
                                            'account-created','account-suspended',
                                            'account-reinstated','passphrase-changed')),
  at          timestamptz not null default now(),
  -- Operational detail only. NEVER a passphrase, a token, or a hash.
  detail      text
);

create index if not exists ticket_staff_audit_at_idx on ticket_staff_audit (at desc);
create index if not exists ticket_staff_audit_account_idx on ticket_staff_audit (account_id, at desc);
create index if not exists ticket_staff_audit_username_idx on ticket_staff_audit (username, at desc);

-- ---------------------------------------------------------------------------
-- Attributing what staff did
-- ---------------------------------------------------------------------------
--
-- The existing `operator` columns hold a readable label. They stay: a label is
-- what a report prints, and it must keep reading correctly even if an account
-- is later renamed or removed.
--
-- staff_account_id is added alongside, because the question asked months later
-- is not "what did the label say" but "which account did this, and is that
-- person still employed here". `on delete set null` rather than cascade: losing
-- an account must never delete the record of an admission.
--
-- Nullable, because every row written under the shared-key preview has no
-- account to point at. That null is the measure of the gap D7 closes, and it is
-- visible in the data rather than inferred.

alter table ticket_admissions
  add column if not exists staff_account_id uuid
  references ticket_staff_accounts (id) on delete set null;

create index if not exists ticket_admissions_staff_idx
  on ticket_admissions (staff_account_id, admitted_at);

alter table ticket_transfer_verifications
  add column if not exists staff_account_id uuid
  references ticket_staff_accounts (id) on delete set null;

-- ---------------------------------------------------------------------------
-- Session housekeeping
-- ---------------------------------------------------------------------------
--
-- Expired sessions are refused by the application whether or not they are still
-- in the table, so this is hygiene rather than a security control. It exists so
-- the table does not grow without limit across events, and so that reading it
-- during an incident shows live sessions rather than a year of history.
--
-- Revoked and expired rows are kept for a grace period, because "was that
-- device signed in at 9:40 p.m." is a question worth being able to answer the
-- morning after.

create or replace function purge_old_staff_sessions(keep_days integer default 30)
returns integer
language plpgsql
as $$
declare
  removed integer := 0;
begin
  with gone as (
    delete from ticket_staff_sessions
     where expires_at < now() - (keep_days || ' days')::interval
    returning token_hash
  )
  select count(*)::integer into removed from gone;
  return removed;
end;
$$;

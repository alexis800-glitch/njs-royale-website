-- NJS Royale — ticketing rollback. DESTRUCTIVE.
--
-- ===========================================================================
-- READ THIS BEFORE RUNNING IT
-- ===========================================================================
--
-- This drops every ticketing table. It destroys orders, payment records,
-- tickets, admissions and staff accounts, and it cannot be undone.
--
-- It exists because a migration without a rollback is a migration nobody can
-- safely try, and the whole point of the isolated Preview database is to be
-- able to try things. It is written for THAT database.
--
-- ===========================================================================
-- WHEN IT IS THE RIGHT TOOL, AND WHEN IT IS NOT
-- ===========================================================================
--
-- RIGHT: the isolated test or Preview database, before any real sale, when the
-- schema needs to be rebuilt from scratch.
--
-- WRONG: anywhere a guest has bought a ticket. After the first real sale this
-- file is not a rollback, it is data destruction. A schema change after that
-- point is a forward migration — 003, 004 — that preserves rows. There is no
-- rollback from having taken somebody's money.
--
-- It is kept DELIBERATELY SEPARATE from the numbered migrations so it cannot be
-- picked up by a runner that applies everything in the directory.
-- scripts/migrate-ticketing.ts will not run it without --rollback AND a typed
-- confirmation of the target database name.
--
-- ===========================================================================
-- WHAT IT DOES NOT TOUCH
-- ===========================================================================
--
-- The `registrations` table, and the pgcrypto extension.
--
-- registrations is the live First Look and Founding Guest data and belongs to a
-- different system. It should not be in the same database as this schema at all
-- — see docs/ticketing-database-plan.md — and every DROP below names its table
-- explicitly rather than using a schema-wide drop, so that even if somebody
-- has pointed this at the wrong database, registrations survives.
--
-- pgcrypto may be in use by registrations (gen_random_uuid), so dropping the
-- extension could break it. It is left alone.

begin;

-- Functions first: they reference the tables.
drop function if exists purge_old_staff_sessions(integer);
drop function if exists release_lapsed_ticket_holds(timestamptz);

-- Then tables, in dependency order. `cascade` is deliberately NOT used: if a
-- dependency exists that this list does not know about, the drop should fail
-- loudly rather than quietly taking something else with it.
drop table if exists ticket_staff_audit;
drop table if exists ticket_staff_sessions;

-- Admissions and verifications reference staff accounts, so their columns go
-- before the accounts table does.
alter table if exists ticket_admissions drop column if exists staff_account_id;
alter table if exists ticket_transfer_verifications drop column if exists staff_account_id;
drop table if exists ticket_staff_accounts;

drop table if exists ticket_admissions;
drop table if exists tickets;
drop table if exists ticket_transfer_verifications;
drop table if exists ticket_transfer_declarations;
drop table if exists ticket_payment_events;
drop table if exists ticket_capacity;
drop table if exists ticket_order_lines;
drop table if exists ticket_orders;
drop table if exists ticket_categories;
drop table if exists ticket_events;

-- One transaction, so a failure part-way leaves the schema as it was rather
-- than half dropped. Postgres supports transactional DDL; this is the reason
-- to use it.
commit;

-- NJS Royale — event ticketing storage.
--
-- ===========================================================================
-- STATUS: PROPOSED. NOT APPLIED TO ANY DATABASE.
-- ===========================================================================
--
-- This migration has not been run against Production, Preview, or any Neon
-- branch. Applying it needs NJS approval, and applying it to Production needs
-- the credential question in docs/registration-meta-verification.md settled
-- first. It is here to be reviewed, not to be run by whoever reads it next.
--
-- Run with the DIRECT (unpooled) connection string, as scripts/migrate.mjs
-- does for the registrations table. Safe to re-run.
--
-- ===========================================================================
-- WHY THIS IS NEEDED AT ALL
-- ===========================================================================
--
-- The prototype runs on an in-memory store, which cannot sell a ticket. Three
-- requirements are impossible without one shared transactional store:
--
--   OVERSELLING. Two guests buying the last VIP ticket at the same instant must
--   not both succeed. On Vercel they are served by different instances with
--   separate memory, so the check and the allocation have to happen inside one
--   database transaction.
--
--   DUPLICATE SCANS. A ticket admitted at one gate must be refused at another a
--   second later.
--
--   RECONCILIATION. Finance agrees a bank statement against orders months
--   later. That is durable storage by definition.
--
-- ===========================================================================
-- PERSONAL DATA
-- ===========================================================================
--
-- orders holds a guest's name, email and telephone. Access is server-side only.
-- No card number, no expiry and no security code appears anywhere in this
-- schema, and none ever may: card data stays on the processor's hosted page, so
-- NJS never receives it. payment_events holds only a provider reference, a
-- status and an amount.

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------------
-- Events and categories
-- ---------------------------------------------------------------------------
--
-- Mirrors lib/ticketing/catalogue.ts. The code is authoritative for the
-- December 19 event; these tables exist so later experiences — rooftop,
-- restaurant, swimming academy, cinema — can be added without a deployment,
-- and so a sold ticket keeps a foreign key to something real.

create table if not exists ticket_events (
  id            text        primary key,
  slug          text        not null unique,
  name          text        not null,
  date_iso      date        not null,
  sales_status  text        not null default 'announced'
                            check (sales_status in ('announced','on-sale','sold-out','closed')),
  created_at    timestamptz not null default now()
);

create table if not exists ticket_categories (
  id            text        not null,
  event_id      text        not null references ticket_events (id) on delete cascade,
  name          text        not null,
  -- How many people one unit admits. 1 for Regular and VIP, 6 for a table.
  admits        smallint    not null check (admits >= 1),
  -- NULL until NJS approves a price. An order against NULL is refused by the
  -- application, not defaulted to zero.
  price_minor   bigint      check (price_minor is null or price_minor >= 0),
  currency      text        not null default 'NGN',
  -- NULL means UNKNOWN, never unlimited. The application refuses to sell
  -- against it.
  capacity      integer     check (capacity is null or capacity >= 0),
  rank          smallint    not null default 0,
  primary key (event_id, id)
);

-- ---------------------------------------------------------------------------
-- Orders
-- ---------------------------------------------------------------------------

create table if not exists ticket_orders (
  id                 uuid        primary key default gen_random_uuid(),

  -- The guest-facing reference: NJS-D19-7F3K2P. Unguessable, so it can be used
  -- to retrieve an order without exposing other people's.
  reference          text        not null unique,
  event_id           text        not null references ticket_events (id),

  status             text        not null
                                 check (status in ('draft','pending_payment','awaiting_verification',
                                                   'paid','fulfilled','expired','cancelled','refunded')),

  full_name          text        not null,
  email              text        not null,
  phone              text        not null,
  phone_display      text        not null,
  party_name         text,

  -- Computed server-side from the catalogue, never accepted from a browser.
  total_minor        bigint      not null check (total_minor >= 0),
  currency           text        not null default 'NGN',
  -- False while taxes and service charges are unconfirmed: what is shown is a
  -- ticket subtotal, not a final payable amount.
  total_is_final     boolean     not null default false,

  method             text        check (method in ('paystack','bank-transfer')),

  -- Client-generated, one per form instance. Makes a double-click one order.
  submission_id      uuid        not null unique,

  created_at         timestamptz not null default now(),
  hold_expires_at    timestamptz,
  paid_at            timestamptz
);

create index if not exists ticket_orders_event_status_idx on ticket_orders (event_id, status);
create index if not exists ticket_orders_created_idx on ticket_orders (created_at desc);
create index if not exists ticket_orders_email_idx on ticket_orders (email);
-- For the hold-expiry sweep.
create index if not exists ticket_orders_hold_idx on ticket_orders (hold_expires_at)
  where hold_expires_at is not null;

create table if not exists ticket_order_lines (
  id                 uuid        primary key default gen_random_uuid(),
  order_id           uuid        not null references ticket_orders (id) on delete cascade,
  category_id        text        not null,
  -- Snapshots, so a later rename or repricing cannot rewrite a sold order.
  category_name      text        not null,
  admits_per_unit    smallint    not null check (admits_per_unit >= 1),
  quantity           integer     not null check (quantity > 0),
  unit_price_minor   bigint      not null check (unit_price_minor >= 0),
  line_total_minor   bigint      not null check (line_total_minor >= 0),
  unique (order_id, category_id)
);

create index if not exists ticket_order_lines_category_idx on ticket_order_lines (category_id);

-- ---------------------------------------------------------------------------
-- Capacity
-- ---------------------------------------------------------------------------
--
-- ===========================================================================
-- HOW OVERSELLING IS ACTUALLY PREVENTED
-- ===========================================================================
--
-- A counter row per category, with a CHECK that allocated never exceeds
-- capacity. An order allocates by UPDATE ... SET allocated = allocated + n in
-- the same transaction that inserts the order, and the CHECK rejects the
-- transaction if that would oversell.
--
-- Why a counter rather than `select sum(quantity) ... where status in (...)`:
-- the sum is read-then-write. Two transactions can both read the same sum under
-- Postgres's default READ COMMITTED isolation and both proceed. A conditional
-- UPDATE on one row takes a row lock, so the second transaction blocks until
-- the first commits and then sees the new value. The constraint then does the
-- refusing, which means correctness does not depend on the application
-- remembering to check.
--
-- The trade-off is that the counter must be decremented when a hold lapses or
-- an order is cancelled or refunded. That is what release_capacity below is
-- for, and the reconciliation report compares the counter against the orders
-- so a drift is visible rather than silent.

create table if not exists ticket_capacity (
  event_id      text        not null,
  category_id   text        not null,
  capacity      integer     not null check (capacity >= 0),
  allocated     integer     not null default 0 check (allocated >= 0),
  primary key (event_id, category_id),
  foreign key (event_id, category_id) references ticket_categories (event_id, id) on delete cascade,
  -- The constraint that does the work.
  constraint ticket_capacity_not_oversold check (allocated <= capacity)
);

-- ---------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------

create table if not exists ticket_payment_events (
  id            uuid        primary key default gen_random_uuid(),
  order_id      uuid        not null references ticket_orders (id) on delete cascade,
  provider      text        not null,
  -- The provider's own EVENT id. THE IDEMPOTENCY KEY, with provider: a webhook
  -- delivered twice inserts once, and the second insert is a no-op through
  -- `on conflict do nothing`. Same shape the registrations table already uses.
  --
  -- Deliberately NOT the transaction reference. Several events share one
  -- transaction -- a session is initialised, then it succeeds, then perhaps it
  -- is refunded -- so keying on the transaction makes the later ones collide
  -- with the first and be discarded. Initialisation therefore stores
  -- 'init:<ref>' and a verified transfer stores 'BANK-<statement ref>'.
  provider_ref  text        not null,
  -- The transaction to reverse if this order is refunded. Not unique per event,
  -- which is precisely why it is not the key.
  transaction_ref text,
  kind          text        not null,
  amount_minor  bigint,
  currency      text,
  -- Operational detail only. Never a card number, never a secret, never a full
  -- webhook payload.
  detail        text,
  recorded_at   timestamptz not null default now(),
  unique (provider, provider_ref)
);

create index if not exists ticket_payment_events_order_idx on ticket_payment_events (order_id, recorded_at);

-- A guest's own account of a transfer. Evidence of nothing; recorded so
-- Accounts know what to look for on the statement.
create table if not exists ticket_transfer_declarations (
  order_id           uuid        primary key references ticket_orders (id) on delete cascade,
  declared_minor     bigint      not null check (declared_minor >= 0),
  currency           text        not null default 'NGN',
  declared_reference text,
  declared_at        timestamptz not null default now()
);

-- What Accounts actually found. The only thing that counts as payment by
-- transfer. Separate table from the declaration on purpose: the two must never
-- be confused, and a screenshot is never confirmation.
create table if not exists ticket_transfer_verifications (
  order_id         uuid        primary key references ticket_orders (id) on delete cascade,
  verified_by      text        not null,
  confirmed_minor  bigint      not null check (confirmed_minor >= 0),
  currency         text        not null default 'NGN',
  -- The bank's own reference from the statement. Unique, so the same statement
  -- line cannot be used to verify two different orders.
  bank_reference   text        not null unique,
  verified_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------

create table if not exists tickets (
  id             uuid        primary key default gen_random_uuid(),
  -- Printed under the QR code for a human to read out: T-9HK4M2QX.
  serial         text        not null unique,
  order_id       uuid        not null references ticket_orders (id) on delete cascade,
  event_id       text        not null references ticket_events (id),
  category_id    text        not null,
  category_name  text        not null,

  -- Total admissions this ticket grants, and how many are used. The pair is
  -- what makes a Table for 6 work: a party may arrive together or in twos.
  admits         smallint    not null check (admits >= 1),
  admitted       smallint    not null default 0 check (admitted >= 0),

  status         text        not null default 'valid'
                             check (status in ('valid','fulfilled','fully_admitted','void')),

  issued_at      timestamptz not null default now(),
  -- The signed payload the QR code encodes. Held so a ticket can be
  -- re-rendered without re-signing, and so a key rotation is detectable.
  qr_payload     text        not null,

  -- The invariant that stops over-admission even if application logic is wrong.
  constraint tickets_not_over_admitted check (admitted <= admits)
);

create index if not exists tickets_order_idx on tickets (order_id);
create index if not exists tickets_event_idx on tickets (event_id, status);

-- ---------------------------------------------------------------------------
-- Admissions
-- ---------------------------------------------------------------------------
--
-- Append-only: the audit trail for the gate. Never updated, never deleted, so
-- "who let this person in, at which gate, at what time" always has an answer.
--
-- Single-use enforcement is the UPDATE on tickets.admitted guarded by
-- tickets_not_over_admitted, performed in the same transaction as the insert
-- here. A copied QR code presented at a second gate fails that constraint.

create table if not exists ticket_admissions (
  id            uuid        primary key default gen_random_uuid(),
  ticket_id     uuid        not null references tickets (id) on delete cascade,
  event_id      text        not null references ticket_events (id),
  count         smallint    not null check (count >= 1),
  admitted_at   timestamptz not null default now(),
  gate_id       text        not null,
  operator      text        not null,
  -- True where the scan happened offline and was reconciled later. Kept visible
  -- because an offline admission carries a real risk the same ticket was
  -- admitted at another gate in the same window.
  offline       boolean     not null default false,
  -- Set only for an offline scan: the device's own idempotency key, so
  -- replaying a queue does not record the same admission twice.
  device_ref    text,
  unique (ticket_id, device_ref)
);

create index if not exists ticket_admissions_event_idx on ticket_admissions (event_id, admitted_at);
create index if not exists ticket_admissions_ticket_idx on ticket_admissions (ticket_id);

-- ---------------------------------------------------------------------------
-- Capacity release
-- ---------------------------------------------------------------------------
--
-- Returns capacity when a hold lapses. Written as a function rather than left
-- to the application because it must run in one statement: reading the lines,
-- deciding, and then decrementing would race with a concurrent purchase.
--
-- There is no scheduler in this project, so nothing calls this periodically
-- yet. The prototype expires holds on the order path instead, which means a
-- lapsed hold can sit with a stale status until somebody next tries to buy.
-- A real deployment wants both: this on a timer, AND the check on the order
-- path. That is on the open-decisions list.

create or replace function release_lapsed_ticket_holds(now_at timestamptz default now())
returns integer
language plpgsql
as $$
declare
  released integer := 0;
begin
  with lapsed as (
    update ticket_orders
       set status = 'expired', hold_expires_at = null
     where status in ('pending_payment', 'awaiting_verification')
       and hold_expires_at is not null
       and hold_expires_at <= now_at
    returning id, event_id
  ),
  freed as (
    select l.event_id, line.category_id, sum(line.quantity)::integer as units
      from lapsed l
      join ticket_order_lines line on line.order_id = l.id
     group by l.event_id, line.category_id
  ),
  applied as (
    update ticket_capacity c
       set allocated = greatest(0, c.allocated - f.units)
      from freed f
     where c.event_id = f.event_id
       and c.category_id = f.category_id
    returning c.event_id
  )
  -- Counted from `lapsed`, which holds exactly the orders THIS call expired.
  --
  -- It previously counted every order already in 'expired' with no hold, which
  -- grows for the life of the event: the second sweep of an evening would
  -- report the first sweep's work as its own, and a caller logging the figure
  -- would see holds being released that nothing had released. `applied` is not
  -- referenced below, which is deliberate and safe — Postgres runs a
  -- data-modifying CTE exactly once and to completion whether or not the
  -- primary query reads it.
  select count(*)::integer into released from lapsed;

  return released;
end;
$$;

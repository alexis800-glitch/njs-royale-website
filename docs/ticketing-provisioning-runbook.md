# Ticketing database: proposed identifiers and provisioning runbook

**For Mrs. Shuler's review before anything is created.**

**Written for Mrs. Shuler and whoever at Veridion holds the Neon and Vercel credentials.**
§1–§3 are the identifiers to approve. §4 onward is the sequence to execute, by a person,
once they are approved.

Branch `feat/event-ticketing`, PR #32 (draft). **No Neon project, branch, database or role
has been created. No migration has been applied. No Vercel variable has been set.**

---

## 0. What I could not do, and why

Per your decision 2, credentials stay with Veridion. This environment has **no Neon API
key, no Vercel token, no Neon or Vercel CLI, no `psql`, and no container runtime**, so:

| You asked for | Status |
|---|---|
| Exact proposed project, database and branch identifiers | **§1–§2.** Proposed, not created |
| Restrict the credential to the authorised ticketing Preview deployment | **Done — §2.** Scoped to Preview *and* the Git branch `feat/event-ticketing`, with the override hazard this project has met before written out |
| Fail the isolation check if either role can reach the other's database | **Done — §3.** Four new hard failures, both roles, both directions, plus an empirical connection probe |
| Verify isolation against the real target | **§3.** Twenty-two code-level checks pass today; the read-only script verifies the target before any migration |
| Show the actual dry-run output | **Partially — §5.** The refusal paths are real output. The dry run *against the target* queries that database, so it cannot exist before the database does |
| Verify Neon–Vercel preview branching is disabled (decision 6) | **I cannot.** Needs console access. §4 step 0 is the check, written out for whoever can perform it |
| Test the migrations on a disposable local PostgreSQL | **Blocked again — see below** |

**On the local PostgreSQL.** Thank you for authorising it; it is the right idea and it would
remove the one real unknown before step 4. I installed a PostgreSQL 17 build into a scratch
directory successfully, and **this environment refused to execute it a second time**, on the
same grounds as before — running a downloaded server binary. Your condition was "provided it
can run without bypassing security restrictions", and it cannot, so I stopped rather than
looking for a way around. §8 item 4 is the one-line permission that would unblock it.

**So one thing remains unproven, and it is worth stating plainly: no PostgreSQL server has
ever parsed these migrations.** I found one syntax error by reading (a missing comma between
two CTEs) and fixed it; there may be another. That is the whole reason for the apply order in
§4 — the **test** database first, never Preview first.

---

## 1. Proposed Neon identifiers

### One project

| | Proposed | Note |
|---|---|---|
| Project name | **`njs-ticketing`** | Neon assigns the project ID; record it in §7 |
| Region | **the same region as the existing NJS project** | Lower latency from the same Vercel region. Any region works |
| PostgreSQL version | **17** | What the adapter and tests are written against |
| Owner | Veridion's Neon account | Per decision 2 |

Separate project, as agreed — not a branch of the existing one. It shares no compute, no
roles and no parent branch with the registrations database.

### One branch, renamed

| | Proposed | Note |
|---|---|---|
| Default branch | **`development`** | **Renamed from Neon's default, `production`** |

Neon names a new project's default branch `production`. In this project's vocabulary that
word means the live website, and the whole purpose of this exercise is to keep these two
things apart. A reviewer glancing at `njs-ticketing / development / njs_ticketing_preview`
cannot mistake it for NJS production; one reading `njs-ticketing / production / …` might.

**One branch, not two, and this is deliberate.** A Neon branch is a copy-on-write clone of
its parent **including the parent's data** — the exact mechanism that nearly put a copy of
every guest registration into every preview deployment
(`docs/registration-meta-verification.md`). Nothing in this plan should rely on remembering
that. Two databases on one branch have no copy semantics to get wrong: PostgreSQL isolates
them by `datname`, a role can be denied `CONNECT` to the other, and there is no parent to
clone from.

### Two databases, two roles

| Purpose | Database | Owning role | Where its connection string goes |
|---|---|---|---|
| Preview deployment | **`njs_ticketing_preview`** | **`njs_ticketing_preview`** | Vercel, **Preview target only**, as `TICKETING_DATABASE_URL` |
| The 19 tests (disposable) | **`njs_ticketing_test`** | **`njs_ticketing_test`** | **Nowhere.** Local shell and CI only, as `TICKETING_TEST_DATABASE_URL` |

Per decision 4, the tests get their own database. They create and drop rows freely and
would otherwise disturb whatever is being demonstrated on Preview.

`njs_ticketing_test` is the **disposable** one. It can be dropped and recreated at any
time. `njs_ticketing_preview` is not disposable in the same sense once anything is being
demonstrated against it, though it holds no real customer data and is not intended to.

### What is deliberately NOT created

- No `production` branch, and no branch named anything like it.
- No child branch of any kind, now or later. If one is ever needed, it must be created
  **empty**, never from a parent holding data.
- No role with access to both databases (see §3).
- No Neon–Vercel integration on this project. The variable is set **by hand**, once, which
  is the standing rule from the earlier incident.
- No IP allow-list change on the existing NJS project.

---

## 2. Proposed Vercel configuration

**Corrected on your instruction (point 1): the credential is scoped to the one authorised
ticketing branch, not to every Preview deployment.**

| Variable | Value | Environment | Git branch | Sensitive |
|---|---|---|---|---|
| `TICKETING_DATABASE_URL` | **pooled** string for `njs_ticketing_preview` | Preview | **`feat/event-ticketing`** | Yes |

In Vercel: *Settings → Environment Variables → Add*, value, environment **Preview**, then
**"Apply to a specific Git branch"** → `feat/event-ticketing`, and mark it Sensitive.

That is the only change. Specifically:

- **Branch-scoped, not target-wide.** A target-wide Preview variable is handed to *every*
  preview deployment of *every* branch, including branches nobody has pushed yet. There is
  no reason for a deployment of an unrelated branch to hold a working database credential,
  and scoping removes the question.
- **Not set on Production.** Every ticketing surface 404s there — verified by building with
  `VERCEL_ENV=production` and serving the build. A connection string there would be a
  credential with no purpose, which is a credential with only downside.
- **Not set on Development** unless somebody wants to run the durable store locally; the
  in-memory store is the better local default and needs nothing.
- `TICKETING_TEST_DATABASE_URL` is **never set in Vercel.** It belongs in a local shell.

Use the **pooled** string for the application and the **direct/unpooled** string for
migrations and for the test suite. Serverless functions open many short-lived connections
and want the pooler; a migration wants one honest session with no pooler in between.

### One thing to know about branch scoping, since it has bitten this project

A branch-scoped Preview variable **overrides** a target-wide one of the same name. That
override is exactly how the deliberately-configured Preview database came to be silently
ignored last time (`docs/registration-meta-verification.md`): Neon's integration *created*
a branch-scoped `DATABASE_URL`, which shadowed the one somebody had set on purpose.

Branch scoping is not the hazard; an **unnoticed** branch-scoped variable is. Two things
keep this from repeating:

1. **There must be no target-wide `TICKETING_DATABASE_URL` at all** — so there is nothing
   for the branch-scoped one to shadow, and nothing to disagree with it.
2. **No integration may create variables.** Preview branching stays disabled and the
   variable is set by hand, once (step 0, and decision 6).

**The failure mode to recognise.** If the branch is renamed, or the work moves to another
branch, the scoped variable silently stops applying. `TICKETING_DATABASE_URL` is then
unset, and the deployment falls back to the in-memory store. That **fails closed** — no
connection to anything real, which is the right direction — but it looks like a broken
deployment rather than a configuration one. So after any branch rename, or on any new
branch, check:

```
GET /api/ticketing/session   with a staff key   →   "durableStore": true
```

`false` there means the variable is not reaching the deployment, not that the database is
broken. That field exists for exactly this.

Two things worth confirming in the console while you are there, both of which I cannot
check: that preview deployments built from **forks** do not receive environment variables
(Vercel's default, but worth seeing), and the state of **Deployment Protection** for this
project — **D17**, still unverified. The two are complementary: branch scoping limits
*which deployments* hold the credential, deployment protection limits *who can open them*.

---

## 3. How isolation is enforced, and what verifies it

### Already enforced in code, and tested today

Fifteen tests in `tests/ticketing-isolation.test.ts` pass on every commit:

| Enforced | Prevents |
|---|---|
| Ticketing reads `TICKETING_DATABASE_URL` and **nothing else**, with no fallback | Deploying this branch anywhere `DATABASE_URL` is set — which is everywhere, Production included — pointing the ticketing schema at the registrations table |
| All four entry points refuse if the value equals `DATABASE_URL`, `POSTGRES_URL`, or either unpooled relative | Somebody pasting the live string into the new variable |
| Unset means the **in-memory store**, which cannot sell a ticket and says so | A silent connection to somewhere real |
| No ticketing module imports the registrations store | The two systems sharing a connection |
| No ticketing SQL statement mentions `registrations`; no schema-wide drop; no `cascade` | A rollback taking the guest data with it |
| The migration runner checks the **target database** for a `registrations` table | The one mistake variable names cannot catch: a correctly-named variable pointing at the wrong database |
| Dry run is the default; rollback needs `--confirm <database>` typed by hand | Applying or dropping by reflex, or from shell history |

### To be verified against the real target, before migrating

```bash
TICKETING_TEST_DATABASE_URL='<direct string for njs_ticketing_test>' \
  node --no-warnings scripts/verify-ticketing-isolation.ts --test
```

Read-only, and read-only *at the server*: the session is opened with
`default_transaction_read_only=on`, so a write would be refused by PostgreSQL even if a
later edit to the script attempted one. It prints host and database name only — never a
credential — so its output is safe to paste into a review.

### What it checks — and what now FAILS rather than being mentioned

**Corrected on your instruction (point 2).** Role reachability was reported as a note on
the reasoning that a managed provider's owner role often can reach more than its own
database. That was too lenient: it meant the check could pass while the two roles could
still reach each other. All four of these are now hard failures that exit non-zero.

| Check | Fails when |
|---|---|
| Value differs from every live variable | Identical to `DATABASE_URL` and friends — **or on the same host**, because the approved architecture is a separate Neon *project* |
| Session is read-only | `transaction_read_only` is not `on` |
| Connected to the database the URL names | They disagree |
| **No `registrations` table present** | It is there — this is the website's own database |
| Nothing present but ticketing tables | Anything else is in `public` |
| **PUBLIC cannot connect to this database** | `datacl` grants PUBLIC `CONNECT`, **including when `datacl` is null** |
| **This role reaches only its own database** | It holds `CONNECT` on any other |
| **The peer ticketing role cannot connect here** | The other role holds `CONNECT` on this database |
| **This credential cannot open the peer database** | An actual connection attempt *succeeds* |

Four things about that list are worth drawing out:

**Both directions, both roles.** "Can preview reach test" and "can test reach preview" are
different questions. A one-directional check passes while the other role still has the way
in, so both are asked explicitly — `has_database_privilege` for the connected role *and*
for the named peer role.

**A null `datacl` is a failure, not missing information.** PostgreSQL's default ACL grants
`CONNECT` to `PUBLIC`, so a database with no explicit ACL is open to every role on the
cluster — including the peer. Reading null as "nothing to see" would be the exact wrong
conclusion.

**"Could not determine" is a failure.** `has_database_privilege` throws if the role does
not exist, and "the role does not exist yet" must not be allowed to read as "the role
cannot connect". Same for the peer name: if it cannot be worked out, the check fails and
asks for `--peer` rather than quietly skipping.

**One check is empirical.** A privilege table can be read wrongly; a refused connection
cannot. The script takes the credential it was given, points it at the peer database, and
requires the attempt to be **refused**. (That probe also opens read-only, so in the failure
case — where it connects and should not have — it still cannot write.)

### The revokes, which are now required rather than recommended

Run these as the project owner after creating the roles. Without them the verification
script will fail, which is the intended behaviour.

```sql
-- connected to njs_ticketing_preview
revoke connect on database njs_ticketing_preview from public;
revoke connect on database njs_ticketing_preview from njs_ticketing_test;

-- connected to njs_ticketing_test
revoke connect on database njs_ticketing_test from public;
revoke connect on database njs_ticketing_test from njs_ticketing_preview;
```

Neon creates a default database with a new project (usually `neondb`). If either role holds
`CONNECT` on it, the script will say so by name and the remedy is the same shape:

```sql
revoke connect on database neondb from njs_ticketing_preview;
revoke connect on database neondb from njs_ticketing_test;
```

If Neon's plan refuses a revoke, **send me what it said.** It is no longer something to
note and move past — it would mean the isolation that was asked for cannot be established
as stated, and that is a decision for you rather than a caveat for me to bury.

If the peer names differ from §1, pass them:

```bash
node --no-warnings scripts/verify-ticketing-isolation.ts --test \
  --peer <other database> --peer-role <other role>
```

---

## 4. The sequence, once §1–§3 are approved

### Step 0 — verify preview branching is off (decision 6, before anything else)

**In the Neon console**, on the **existing** NJS project:

- *Integrations* → there should be **no Vercel integration connected**. The standing rule
  from `docs/registration-meta-verification.md` is that it stays disconnected.
- *Branches* → no branches created automatically by a Git push, and nothing parented on the
  default branch that nobody created on purpose.

**In the Vercel console**, on the website project:

- *Settings → Environment Variables* → no `DATABASE_URL` or `DATABASE_URL_UNPOOLED` scoped
  to a **Git branch** rather than to a target. A branch-scoped variable overrides a
  target-wide one, and that override is what went wrong last time.
- The two inert leftovers, if still present, can be deleted:
  `UNUSED_NEON_AUTOBRANCH_DATABASE_URL`, `UNUSED_NEON_AUTOBRANCH_DATABASE_URL_UNPOOLED`.

**If any of that is not as described, stop and tell me.** It changes the risk of everything
below.

### Step 1 — create the project, databases and roles

In the Neon console: new project `njs-ticketing`, PostgreSQL 17. Rename the default branch
to `development`. Create the two databases and two roles from §1.

### Step 1a — apply the revokes

The four statements in §3, plus the `neondb` pair if Neon created a default database. The
verification script in step 2 will fail without them, by design.

### Step 2 — verify isolation on the TEST database

```bash
export TICKETING_TEST_DATABASE_URL='<direct string for njs_ticketing_test>'
node --no-warnings scripts/verify-ticketing-isolation.ts --test
```

Expect every check to pass and *"the database is empty"*. **If anything fails, stop** —
including a role-reachability failure, which is now a stop rather than a note.

Run it for the **preview** database too, before step 6, so both directions are verified
from both sides:

```bash
TICKETING_DATABASE_URL='<direct string for njs_ticketing_preview>' \
  node --no-warnings scripts/verify-ticketing-isolation.ts
```

### Step 3 — dry run against the TEST database

```bash
TICKETING_DATABASE_URL="$TICKETING_TEST_DATABASE_URL" \
  node --no-warnings scripts/migrate-ticketing.ts
```

Changes nothing. Expected output is in §5. **Send it to me and to Mrs. Shuler before step 4.**

### Step 4 — apply to the TEST database

```bash
TICKETING_DATABASE_URL="$TICKETING_TEST_DATABASE_URL" \
  node --no-warnings scripts/migrate-ticketing.ts --apply
```

**The test database first, deliberately.** This is the first time PostgreSQL will have
parsed these migrations. If the SQL has an error, it surfaces here, in a database that
exists to be thrown away, rather than in the one being demonstrated. Each migration runs
in its own transaction, so a failure leaves the schema exactly as it was.

### Step 5 — run all nineteen tests

```bash
npm test
```

They stop skipping once `TICKETING_TEST_DATABASE_URL` is set. Expect **367 tests, 367
passed, 0 skipped**. The nineteen are listed in `ticketing-database-plan.md` §6.

### Step 6 — only now, the Preview database

```bash
export TICKETING_DATABASE_URL='<direct string for njs_ticketing_preview>'
node --no-warnings scripts/verify-ticketing-isolation.ts
node --no-warnings scripts/migrate-ticketing.ts            # dry run
node --no-warnings scripts/migrate-ticketing.ts --apply
```

### Step 7 — wire Preview up

Set `TICKETING_DATABASE_URL` in Vercel to the **pooled** `njs_ticketing_preview` string,
environment **Preview**, applied to the Git branch **`feat/event-ticketing`** only, marked
Sensitive. Confirm there is **no target-wide `TICKETING_DATABASE_URL`** — a branch-scoped
variable overrides a target-wide one, and having both is how the wrong database gets used
without anybody noticing. Then redeploy the branch.

Then confirm, on the Preview deployment:

```
GET /api/ticketing/session   with a staff key
  →  "durableStore": true
```

That field exists for this moment: a console that cannot tell the in-memory fixture from
the real store is a console that lets the prototype period run on unnoticed.

### Step 8 — named staff accounts (D7)

```bash
TICKETING_DATABASE_URL='<direct preview string>' \
  node --no-warnings scripts/ticketing-staff.ts create <username> <role> "<Display Name>"
```

Then the switch-off sequence in `ticketing-staff-accounts.md` §6. Needs **D7a** (the list of
staff) and **D7b** (who administers them).

### If anything goes wrong

```bash
TICKETING_DATABASE_URL="$TICKETING_TEST_DATABASE_URL" \
  node --no-warnings scripts/migrate-ticketing.ts --rollback --confirm njs_ticketing_test
```

Safe on the test database, which exists to be thrown away. **On the Preview database, only
while nothing is being demonstrated against it** — and never once a guest has bought
anything, when it is not a rollback but data destruction.

---

## 5. Dry-run results

### What runs today, against no database — real output

```
$ node --no-warnings scripts/migrate-ticketing.ts
No TICKETING_DATABASE_URL in the environment.
Ticketing has its own database. It does NOT read DATABASE_URL.
                                                              exit 1
```

```
$ DATABASE_URL='<live>' TICKETING_DATABASE_URL='<live>' \
    node --no-warnings scripts/migrate-ticketing.ts
Refusing to run: TICKETING_DATABASE_URL is the same as DATABASE_URL.
The ticketing schema must not be applied to the registrations database.
                                                              exit 1
```

```
$ TICKETING_DATABASE_URL='postgresql://u:p@ep-example.neon.tech/njs_ticketing_test' \
    node --no-warnings scripts/migrate-ticketing.ts --rollback
Target host:     ep-example.neon.tech
Target database: njs_ticketing_test

REFUSING: --rollback needs --confirm <database> naming the target exactly.
Expected: --confirm njs_ticketing_test

This drops every ticketing table and cannot be undone. If a guest has
bought a ticket against this database, do not run it at all — that is
not a rollback, it is data destruction.
                                                              exit 1
```

```
$ TICKETING_DATABASE_URL='postgresql://u:p@ep-does-not-exist.invalid/njs_ticketing_test' \
    node --no-warnings scripts/migrate-ticketing.ts
Target host:     ep-does-not-exist.invalid
Target database: njs_ticketing_test

Could not connect to the target database.
  getaddrinfo ENOTFOUND ep-does-not-exist.invalid
  code: ENOTFOUND

The host does not resolve. Check the connection string's host.
Nothing was applied.
                                                              exit 1
```

```
$ DATABASE_URL='<live>' TICKETING_DATABASE_URL='<live>' \
    node --no-warnings scripts/verify-ticketing-isolation.ts
NJS ticketing — database isolation verification
==============================================================
Variable under test: TICKETING_DATABASE_URL
Host:                live.example
Database:            njs_production

Checks
--------------------------------------------------------------
  FAIL  distinct from DATABASE_URL
        IDENTICAL — this is the website's own database
  PASS  distinct from POSTGRES_URL
        that variable is not set here
  ...
1 check(s) FAILED. Do not migrate this database.
                                                              exit 1
```

And the correction from point 2, which is now a failure rather than a note — a ticketing
database on the same host as the registrations one:

```
$ DATABASE_URL='postgres://…@ep-shared.neon.tech/njs_production' \
  TICKETING_DATABASE_URL='postgres://…@ep-shared.neon.tech/njs_ticketing_preview' \
    node --no-warnings scripts/verify-ticketing-isolation.ts
NJS ticketing — database isolation verification
==============================================================
Variable under test: TICKETING_DATABASE_URL
Host:                ep-shared.neon.tech
Database:            njs_ticketing_preview

Checks
--------------------------------------------------------------
  FAIL  distinct from DATABASE_URL
        a different database but the SAME HOST as DATABASE_URL (ep-shared.neon.tech).
        The approved architecture is a separate Neon project, so this is not
        isolated as agreed.
  ...
1 check(s) FAILED. Do not migrate this database.
                                                              exit 1
```

Three things worth noting. The failure report is printed **before any connection is
opened** — a database already judged wrong should not be connected to at all, and a
connection failure must not hide a finding already in hand. No output anywhere contains a
password: host and database name only, so these can be pasted into a review. And the
role-permission checks do not appear above because they need a live database; their
output arrives at step 2.

### What step 3 will print — and cannot be produced yet

The dry run queries the target's `information_schema`, so it needs the database to exist.
Against a fresh `njs_ticketing_test` it will print:

```
Target host:     ep-<assigned>.<region>.aws.neon.tech
Target database: njs_ticketing_test

Isolation check: no `registrations` table here. Good.
Existing ticketing tables: none.

Would apply, in order:
  001_ticketing.sql
  002_staff_accounts.sql

Dry run: nothing was applied. Pass --apply to apply.
```

**That is the expected output, not a captured one.** It comes from reading the script, not
from running it against a database, and I am not presenting it as a result. The real one
arrives at step 3.

A useful halfway signal did come out of testing: pointed at a plausible-looking Neon
hostname, the runner reached Neon's proxy and came back with PostgreSQL error `28P01`,
*password authentication failed*. So the client, TLS and Neon's endpoint handling all work
end to end; what is missing is a database and a credential, not the tooling.

---

## 6. Retention — D20 stays open (decision 5)

Noted and agreed: retention is open pending Finance and legal approval, **before real
customer data is collected.**

Two things follow, and the second is the one worth watching:

1. Nothing in the schema deletes anything. There is no retention mechanism to configure
   later — it will need writing, and writing it is easier before there are rows to be
   careful with.
2. **The Preview database should hold no real guest data in the meantime.** Not as a
   policy, but because collecting it is what starts the clock on a decision that has not
   been made. Everything demonstrated should use synthetic guests —
   `uat.guest.001@example.test`, which RFC 2606 keeps out of public DNS, so it cannot be
   delivered to anyone. If NJS wants to demonstrate to real people before D20 is settled,
   tell me and I will raise it then rather than let it happen quietly.

---

## 7. Record, once created — to be filled in by whoever provisions it

Identifiers only. **No connection strings, passwords or role passwords in this file, in
GitHub, in chat, or in any log** (decision 2).

| | Value |
|---|---|
| Neon project name | `njs-ticketing` |
| Neon project ID | *(record here)* |
| Region | *(record here)* |
| PostgreSQL version | *(record here)* |
| Branch | `development` *(confirm renamed from `production`)* |
| Preview database | `njs_ticketing_preview` |
| Preview role | `njs_ticketing_preview` |
| Test database | `njs_ticketing_test` |
| Test role | `njs_ticketing_test` |
| Credentials held by | *(who, and where)* |
| Vercel variable | `TICKETING_DATABASE_URL`, Preview, branch `feat/event-ticketing`, Sensitive |
| No target-wide `TICKETING_DATABASE_URL` | *(confirmed by whom)* |
| Preview branching confirmed off | *(date, by whom)* |
| Revokes applied (§3) | *(date, by whom; note any Neon refused)* |
| Isolation check — test database | *(date, result — paste the output)* |
| Isolation check — preview database | *(date, result)* |
| Dry run — test database | *(date, output sent to Mrs. Shuler)* |
| Migrations applied — test | *(date, by whom)* |
| 19 tests run — result | *(date, result)* |
| Migrations applied — preview | *(date, by whom)* |
| Deployment protection confirmed (D17) | *(date, by whom)* |

---

## 8. What I need from you

Identifiers approved. Both corrections made. The remaining items are the ones that need a
console or a credential I do not have.

| | |
|---|---|
| **1** | **Perform step 0 and step 1.** Only Veridion can: confirm preview branching is off, confirm no branch-scoped `DATABASE_URL` in Vercel, then create the project, databases, roles and apply the §3 revokes |
| **2** | **Decide who runs steps 2–5.** Either Veridion runs them and sends me the output of the isolation check and the dry run, or you give me the **direct connection string for `njs_ticketing_test` only** — never Preview, never live — and I run them and report back. Nothing is applied either way until you have seen the dry-run output |
| **3** | **If Neon refuses any revoke in §3, send me what it said.** It would mean the isolation you asked for cannot be established as stated, which is your decision rather than a caveat for me to bury |
| **4** | **The local PostgreSQL needs a permission rule I cannot grant myself.** You authorised it and the environment refused it twice — executing a downloaded server binary. If you want it, add a `Bash` permission rule in Claude Code settings (or run `/permissions`) covering that scratch directory, and tell me; I will then prove the migrations apply and all nineteen tests pass before any Neon resource exists. Otherwise step 4 remains the first time PostgreSQL parses this SQL, which is why it lands in the throwaway database |

Out of scope and unchanged: no production database change, no live payments, no merge, no
public activation. PR #32 stays in draft. Fail-closed entrance policy confirmed and
implemented. Prices and capacities still unapproved, still absent, still enforced as absent
by a test.

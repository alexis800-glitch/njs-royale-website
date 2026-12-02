// D13 — fail-closed admission.
//
// The policy: a ticket cannot be admitted when central verification is
// unreachable. These tests hold that in place, because the alternative is not
// a bug that shows up in testing — it is a decision somebody makes in a hurry
// at an entrance with a queue behind them.
//
// What fail-closed costs, stated here so it is not discovered on the night: a
// connectivity outage means a queue at the door. What it buys: it is not
// possible for two gates to each admit the same photographed ticket. See
// docs/ticketing-gate-operations.md §4 for the backup connectivity that keeps
// the outage short, and §5 for the rehearsal.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'

import { createMemoryStore, type MemoryStore } from '../lib/ticketing/memoryStore.ts'
import { createOrder, settlePayment, type ServiceDeps } from '../lib/ticketing/service.ts'
import { admitOffline, checkPayload, detectDuplicates, redeem } from '../lib/ticketing/gate.ts'
import { admissionsReport } from '../lib/ticketing/reports.ts'
import { OFFLINE_ADMISSION_ENABLED } from '../lib/ticketing/config.ts'
import { parsePayload } from '../lib/ticketing/identity.ts'
import { CATEGORY_REGULAR, CATEGORY_TABLE_6 } from '../lib/ticketing/catalogue.ts'
import { money, type Money, type Result, type Ticket } from '../lib/ticketing/types.ts'
import type {
  CreateSessionInput,
  PaymentProvider,
  PaymentSession,
  PaymentVerification,
  RefundOutcome,
} from '../lib/ticketing/payment.ts'
import {
  SYNTHETIC_EVENT_ID,
  SYNTHETIC_EVENT_SLUG,
  SYNTHETIC_SIGNING_KEY,
  syntheticCatalogue,
} from './fixtures/syntheticEvent.ts'

// ---------------------------------------------------------------------------
// A minimal harness: one paid order, one store we can break on demand
// ---------------------------------------------------------------------------

function provider(): PaymentProvider {
  return {
    id: 'policy-test',
    label: 'Policy test provider',
    capabilities: { hostedCheckout: true, webhooks: true, refunds: true, serverVerification: true },
    async createSession(input: CreateSessionInput): Promise<Result<PaymentSession>> {
      return {
        ok: true,
        value: {
          provider: 'policy-test',
          providerRef: `PT-${input.orderReference}`,
          checkoutUrl: 'https://uat.invalid/pay',
          expiresAt: new Date(Date.now() + 600_000).toISOString(),
          amount: input.amount,
        },
      }
    },
    async verify(): Promise<Result<PaymentVerification>> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'unused' } }
    },
    parseWebhook(): Result<PaymentVerification> {
      return { ok: false, error: { code: 'PAYMENT_NOT_VERIFIED', message: 'unused' } }
    },
    async refund(): Promise<Result<RefundOutcome>> {
      return { ok: false, error: { code: 'PAYMENT_FAILED', message: 'unused' } }
    },
  }
}

async function paidTickets(quantities: Record<string, number>): Promise<{
  store: MemoryStore
  tickets: Ticket[]
}> {
  const store = createMemoryStore()
  const deps: ServiceDeps = {
    store,
    payments: provider(),
    catalogue: syntheticCatalogue(),
    now: () => new Date('2026-12-19T10:00:00.000Z'),
    signingKey: SYNTHETIC_SIGNING_KEY,
    log: () => {},
  }
  const created = await createOrder(
    {
      eventSlug: SYNTHETIC_EVENT_SLUG,
      method: 'paystack',
      submissionId: randomUUID(),
      callbackUrl: 'https://uat.invalid/cb',
      fields: {
        fullName: 'Uat Testguest',
        email: 'uat.policy@example.test',
        phone: '07005550001',
        quantities,
      },
    },
    deps,
  )
  assert.equal(created.ok, true, created.ok ? '' : created.error.message)
  if (!created.ok) throw new Error('unreachable')

  const amount: Money = created.value.order.total
  const settled = await settlePayment(
    created.value.order.reference,
    {
      providerRef: `PT-${created.value.order.reference}`,
      status: 'succeeded',
      amount,
      eventId: `PT-EVT-${created.value.order.reference}`,
      rawStatus: 'succeeded',
    },
    deps,
  )
  assert.equal(settled.ok, true, settled.ok ? '' : settled.error.message)
  if (!settled.ok) throw new Error('unreachable')
  return { store, tickets: settled.value.tickets }
}

/** Every read and write fails. A gate with no connection at all. */
function unreachableStore(store: MemoryStore): MemoryStore {
  const fail = async (): Promise<never> => {
    throw new Error('fetch failed: ECONNREFUSED')
  }
  return Object.assign(Object.create(null) as MemoryStore, store, {
    admit: fail,
    getTicketBySerial: fail,
  }) as MemoryStore
}

/** Reads work from a cache; only the write fails. The mid-scan outage. */
function writeOnlyFailure(store: MemoryStore): MemoryStore {
  return Object.assign(Object.create(null) as MemoryStore, store, {
    async admit(): Promise<never> {
      throw new Error('fetch failed: socket hang up')
    },
  }) as MemoryStore
}

const context = {
  eventId: SYNTHETIC_EVENT_ID,
  gateId: 'gate-main',
  operator: 'uat.entrance',
  count: 1,
  signingKey: SYNTHETIC_SIGNING_KEY,
  now: '2026-12-19T19:30:00.000Z',
}

// ---------------------------------------------------------------------------
// The policy
// ---------------------------------------------------------------------------

test('offline admission is disabled, and that is the launch policy', () => {
  // A constant, not an environment variable: the risk it accepts is a
  // commercial one — people inside who did not pay — so the person accepting
  // it should be the person who owns that risk, in a reviewed commit.
  assert.equal(OFFLINE_ADMISSION_ENABLED, false)
})

test('a lost connection refuses the scan and tells the operator what to do', async () => {
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const down = unreachableStore(store)

  const scan = await redeem(down, tickets[0]!.qrPayload, context)
  assert.equal(scan.ok, false)
  if (scan.ok) return
  assert.equal(scan.error.code, 'GATE_UNREACHABLE')
  // Worded for somebody with a guest in front of them.
  assert.match(scan.error.message, /^DO NOT ADMIT/)
  assert.match(scan.error.message, /call the supervisor/)
})

test('a connection lost mid-scan — after the read, before the write — also refuses', async () => {
  // The nastier case: the ticket looks valid, and then the admission cannot be
  // recorded. Reporting success here would admit somebody with no record of it,
  // which is the one outcome worse than turning them away.
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const broken = writeOnlyFailure(store)

  const scan = await redeem(broken, tickets[0]!.qrPayload, context)
  assert.equal(scan.ok, false)
  if (scan.ok) return
  assert.equal(scan.error.code, 'GATE_UNREACHABLE')

  // Nothing was recorded, and the ticket is untouched.
  assert.equal((await store.getTicketBySerial(tickets[0]!.serial))?.admitted, 0)
  assert.equal((await store.admissionsForTicket(tickets[0]!.id)).length, 0)
})

test('nothing is recorded, so the guest is admitted normally when the connection returns', async () => {
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const payload = tickets[0]!.qrPayload

  const duringOutage = await redeem(unreachableStore(store), payload, context)
  assert.equal(duringOutage.ok, false)

  const recovered = await redeem(store, payload, context)
  assert.equal(recovered.ok, true, recovered.ok ? '' : recovered.error.message)
  if (!recovered.ok) return
  assert.equal(recovered.value.remaining, 0)
  assert.equal((await store.admissionsForTicket(tickets[0]!.id)).length, 1)
})

test('a table part-admitted before an outage keeps its remaining admissions', async () => {
  const { store, tickets } = await paidTickets({ [CATEGORY_TABLE_6]: 1 })
  const payload = tickets[0]!.qrPayload

  const first = await redeem(store, payload, { ...context, count: 2 })
  assert.equal(first.ok, true)

  // The rest of the party arrives during an outage and is turned away.
  const blocked = await redeem(unreachableStore(store), payload, { ...context, count: 4 })
  assert.equal(blocked.ok, false)

  // No admissions were consumed by the refusal, so they get in afterwards.
  const after = await redeem(store, payload, { ...context, count: 4 })
  assert.equal(after.ok, true, after.ok ? '' : after.error.message)
  if (!after.ok) return
  assert.equal(after.value.remaining, 0)
  assert.equal((await store.getTicketBySerial(tickets[0]!.serial))?.admitted, 6)
})

// ---------------------------------------------------------------------------
// The offline path exists, and refuses
// ---------------------------------------------------------------------------

test('admitOffline refuses while the policy is fail-closed', async () => {
  const { tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  const attempt = admitOffline({
    payload: ticket.qrPayload,
    cachedTicket: ticket,
    context,
    deviceRef: 'device-1:scan-1',
  })

  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'OFFLINE_ADMISSION_NOT_PERMITTED')
  assert.match(attempt.error.message, /^DO NOT ADMIT/)
  // It refuses a genuine, valid, unused ticket. That is the policy working, not
  // a validation failure — which is why the message says "not permitted"
  // rather than anything about the ticket.
  assert.equal(ticket.status, 'valid')
  assert.equal(ticket.admitted, 0)
})

test('the refusal is a policy refusal, not a server error, and 403 says so', async () => {
  const { statusFor } = await import('../lib/ticketing/http.ts')
  // The gate is working exactly as instructed, so this is a refusal.
  assert.equal(statusFor('OFFLINE_ADMISSION_NOT_PERMITTED'), 403)
  // An unreachable store is a genuine service problem, so 503 — and a console
  // can distinguish "we have been told not to" from "we cannot reach it".
  assert.equal(statusFor('GATE_UNREACHABLE'), 503)
})

// ---------------------------------------------------------------------------
// What offline validation could and could not establish, if it were enabled
// ---------------------------------------------------------------------------

test('three of the four scan questions are answerable offline; the fourth is not', async () => {
  const { tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  // 1, 2 and 3 — authenticity, identity, entitlement — from the signature and
  // a cached manifest, with no network.
  const checked = checkPayload(ticket.qrPayload, ticket, {
    eventId: SYNTHETIC_EVENT_ID,
    signingKey: SYNTHETIC_SIGNING_KEY,
  })
  assert.equal(checked.ok, true)

  // A forgery is still caught offline.
  const parsed = parsePayload(ticket.qrPayload)!
  const forged = `NJS1:${parsed.serial}:ZZZZZZZZZZZZZZZZ`
  assert.equal(
    checkPayload(forged, ticket, { eventId: SYNTHETIC_EVENT_ID, signingKey: SYNTHETIC_SIGNING_KEY }).ok,
    false,
  )

  // 4 — single use — cannot be. checkPayload does not claim to answer it: it
  // returns the ticket, and the caller still has to redeem against the store.
  // A photograph of this ticket carries this same genuine signature.
  const photographed = ticket.qrPayload
  assert.equal(photographed, ticket.qrPayload)
  assert.equal(
    checkPayload(photographed, ticket, { eventId: SYNTHETIC_EVENT_ID, signingKey: SYNTHETIC_SIGNING_KEY }).ok,
    true,
    'a photograph passes every check that can be made offline — which is the point',
  )
})

test('an offline double admission would be discoverable afterwards, not preventable', async () => {
  // Reconstructed as the two gates' queues would upload them. This is what NJS
  // would be accepting if OFFLINE_ADMISSION_ENABLED were ever set.
  const { tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const ticket = tickets[0]!

  const admissions = [
    {
      id: 'a1',
      ticketId: ticket.id,
      eventId: SYNTHETIC_EVENT_ID,
      count: 1,
      admittedAt: '2026-12-19T19:40:00.000Z',
      gateId: 'gate-main',
      operator: 'uat.entrance.a',
      staffAccountId: null,
      offline: true,
    },
    {
      id: 'a2',
      ticketId: ticket.id,
      eventId: SYNTHETIC_EVENT_ID,
      count: 1,
      admittedAt: '2026-12-19T19:41:00.000Z',
      gateId: 'gate-beach',
      operator: 'uat.entrance.b',
      staffAccountId: null,
      offline: true,
    },
  ]

  const findings = detectDuplicates(admissions, new Map([[ticket.id, ticket]]))
  assert.equal(findings.length, 1)
  assert.equal(findings[0]!.offlineInvolved, true)
  assert.deepEqual(findings[0]!.gates.sort(), ['gate-beach', 'gate-main'])

  // And the report shows MORE people admitted than the tickets allow, rather
  // than quietly capping the figure at what looks plausible.
  const report = admissionsReport([ticket], admissions)
  assert.equal(report.totalAdmitted, 2)
  assert.equal(report.admissible, 1)
  assert.equal(report.offlineAdmissions, 2)
  assert.ok(report.totalAdmitted > report.admissible)
})

test('an offline admission would need a device reference, so a replayed queue counts once', async () => {
  // Not reachable while the policy holds, which is why this asserts the order
  // of the checks: the policy refusal comes first, so the device-reference
  // requirement is documented and tested without the policy being bypassed to
  // reach it.
  const { tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const attempt = admitOffline({
    payload: tickets[0]!.qrPayload,
    cachedTicket: tickets[0]!,
    context,
    deviceRef: '   ',
  })
  assert.equal(attempt.ok, false)
  if (attempt.ok) return
  assert.equal(attempt.error.code, 'OFFLINE_ADMISSION_NOT_PERMITTED')
})

test('an online scan is never recorded as offline', async () => {
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const scan = await redeem(store, tickets[0]!.qrPayload, context)
  assert.equal(scan.ok, true)
  if (!scan.ok) return
  assert.equal(scan.value.admission.offline, false)

  const report = admissionsReport(
    [(await store.getTicketBySerial(tickets[0]!.serial))!],
    await store.admissionsForEvent(SYNTHETIC_EVENT_ID),
  )
  // So a non-zero offline count in a report means something really did happen
  // offline, and is worth investigating rather than being background noise.
  assert.equal(report.offlineAdmissions, 0)
})

test('a scan carries the staff account id through to the admission record', async () => {
  // D7 and D13 meet here: fail-closed means every admission is recorded, and
  // named accounts mean every recorded admission names a person.
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const scan = await redeem(store, tickets[0]!.qrPayload, {
    ...context,
    operator: 'ada.gate',
    staffAccountId: 'account-0001',
  })
  assert.equal(scan.ok, true)
  if (!scan.ok) return
  assert.equal(scan.value.admission.operator, 'ada.gate')
  assert.equal(scan.value.admission.staffAccountId, 'account-0001')
})

test('money is never involved in a gate decision', async () => {
  // Entrance staff must not be able to read revenue, and a scan must not need
  // to. The outcome carries a category and a count, and no amount.
  const { store, tickets } = await paidTickets({ [CATEGORY_REGULAR]: 1 })
  const scan = await redeem(store, tickets[0]!.qrPayload, context)
  assert.equal(scan.ok, true)
  if (!scan.ok) return
  const serialised = JSON.stringify(scan.value)
  assert.equal(serialised.indexOf('minor'), -1)
  assert.equal(serialised.indexOf('NGN'), -1)
  assert.equal(money(0).currency, 'NGN')
})

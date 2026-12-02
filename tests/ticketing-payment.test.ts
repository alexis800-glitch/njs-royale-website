import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHmac } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  BANK_ACCOUNT,
  NO_PAYMENT_PROVIDER,
  TRANSFER_VERIFICATION_NOTE,
} from '../lib/ticketing/payment.ts'
import { createMockPaymentProvider, mockSignature } from '../lib/ticketing/payments/mock.ts'
import {
  MODERN_TOLERANCE_SECONDS,
  createPaystackProvider,
  parseModernSignatureHeader,
  verifyLegacySignature,
  verifyModernSignature,
} from '../lib/ticketing/payments/paystack.ts'
import { money } from '../lib/ticketing/types.ts'

// =========================================================================
// A NOTE ON THE KEY-SHAPED STRINGS BELOW
// =========================================================================
//
// Every test credential here is deliberately written with hyphens —
// 'sk_test_not-a-real-key-for-njs-tests', not a run of alphanumerics. They
// still satisfy the prefix checks the adapter makes, which is all these tests
// need, and they cannot be mistaken for a real credential by a person or by a
// scanner.
//
// That is not hypothetical tidiness. The first version of this file used
// 'sk_test_' followed by 24 alphanumeric characters, which is exactly the
// shape of a Stripe test key, and GitHub's push protection refused the push.
// It was right to: a reviewer skimming a diff cannot tell an invented literal
// from a leaked one, and the only safe convention is for test credentials to
// be unmistakable at a glance.

// ---------------------------------------------------------------------------
// Card data must not exist anywhere in this subsystem
// ---------------------------------------------------------------------------

/**
 * Field names that would mean NJS had received card data.
 *
 * Collection belongs on the provider's hosted page so raw card data never
 * touches an NJS server, an NJS log or this repository, which is also what
 * keeps PCI DSS scope at the lightest level. This test walks the whole
 * subsystem so a future edit cannot quietly introduce one.
 */
const FORBIDDEN = [
  'cardNumber',
  'card_number',
  'pan',
  'cvv',
  'cvc',
  'securityCode',
  'security_code',
  'cardPin',
  'card_pin',
  'expiryMonth',
  'expiryYear',
]

function filesUnder(directory: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry)
    if (statSync(path).isDirectory()) {
      out.push(...filesUnder(path))
    } else if (path.endsWith('.ts') || path.endsWith('.tsx')) {
      out.push(path)
    }
  }
  return out
}

test('no card-data field name exists anywhere in the ticketing subsystem', () => {
  // This test file spells the names out, so it excludes itself.
  const files = [...filesUnder('lib/ticketing'), ...filesUnder('components/ticketing'), ...filesUnder('app/api/ticketing')]
  const offenders: string[] = []
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    for (const name of FORBIDDEN) {
      // Match a field or property, not a word inside prose.
      const pattern = new RegExp(`(^|[^A-Za-z])${name}\\s*[:?]`, 'm')
      if (pattern.test(source)) offenders.push(`${file}: ${name}`)
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'NJS must never receive, log or store a card number, expiry or security code',
  )
})

test('the NJS bank account is not invented', () => {
  // A fabricated account number would send a guest's money into the void.
  assert.equal(
    BANK_ACCOUNT,
    null,
    'NJS has not supplied the company account; it must stay null until they do',
  )
})

test('the transfer note says plainly that a screenshot is not confirmation', () => {
  assert.match(TRANSFER_VERIFICATION_NOTE, /screenshot/i)
  assert.match(TRANSFER_VERIFICATION_NOTE, /statement/i)
})

// ---------------------------------------------------------------------------
// The unconfigured provider refuses honestly
// ---------------------------------------------------------------------------

test('an unconfigured provider refuses rather than appearing to work', async () => {
  const session = await NO_PAYMENT_PROVIDER.createSession({
    orderReference: 'NJS-D19-AAAAAA',
    amount: money(1000),
    callbackUrl: 'https://njs.test/cb',
    guestEmail: 'g@example.test',
    description: 'x',
  })
  assert.equal(session.ok, false)
  if (!session.ok) assert.equal(session.error.code, 'PAYMENT_PROVIDER_UNAVAILABLE')

  assert.equal((await NO_PAYMENT_PROVIDER.verify('x')).ok, false)
  assert.equal(NO_PAYMENT_PROVIDER.parseWebhook('{}', 'sig').ok, false)
  assert.equal(
    (await NO_PAYMENT_PROVIDER.refund({ providerRef: 'x', amount: money(1), reason: 'y' })).ok,
    false,
  )
})

// ---------------------------------------------------------------------------
// Paystack: test keys only
// ---------------------------------------------------------------------------

test('a live Paystack secret key is refused', async () => {
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = 'sk_live_thisisnotarealkeyatall'
  try {
    const provider = createPaystackProvider()
    const result = await provider.createSession({
      orderReference: 'NJS-D19-AAAAAA',
      amount: money(1000),
      callbackUrl: 'https://njs.test/cb',
      guestEmail: 'g@example.test',
      description: 'x',
    })
    assert.equal(result.ok, false, 'a live key must never be usable')
    if (!result.ok) assert.equal(result.error.code, 'LIVE_PAYMENTS_NOT_AUTHORISED')
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('an absent Paystack key refuses without reaching the network', async () => {
  const saved = process.env.PAYSTACK_SECRET_KEY
  delete process.env.PAYSTACK_SECRET_KEY
  try {
    const provider = createPaystackProvider()
    const result = await provider.verify('NJS-D19-AAAAAA')
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.error.code, 'PAYMENT_PROVIDER_UNAVAILABLE')
  } finally {
    if (saved !== undefined) process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('a webhook with no signature is refused', () => {
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = 'sk_test_not-a-real-key-for-njs-tests'
  try {
    const provider = createPaystackProvider()
    assert.equal(provider.parseWebhook('{"data":{}}', null).ok, false)
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('a webhook with a correct legacy signature is accepted, and a tampered body is not', () => {
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = key
  try {
    const provider = createPaystackProvider()
    const body = JSON.stringify({
      event: 'charge.success',
      data: { reference: 'NJS-D19-AAAAAA', status: 'success', amount: 32_000_000, currency: 'NGN', id: 991 },
    })
    const signature = createHmac('sha512', key).update(body, 'utf8').digest('hex')

    const accepted = provider.parseWebhook(body, signature)
    assert.ok(accepted.ok)
    if (accepted.ok) {
      assert.equal(accepted.value.status, 'succeeded')
      assert.equal(accepted.value.amount?.minor, 32_000_000)
      assert.equal(accepted.value.providerRef, 'NJS-D19-AAAAAA')
      // A stable event id, so a redelivery is recognised as the same event.
      assert.equal(accepted.value.eventId, 'PS-991')
    }

    // One byte changed in the amount, signature unchanged.
    const tampered = body.replace('32000000', '99999999')
    assert.equal(provider.parseWebhook(tampered, signature).ok, false)
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('a signature verified against the raw body fails if the body is re-serialised', () => {
  // Why the route must read request.text() and not request.json(): a signature
  // covers exact bytes, and JSON.parse followed by JSON.stringify does not
  // reproduce them.
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  const raw = '{ "a": 1,  "b": 2 }'
  const signature = createHmac('sha512', key).update(raw, 'utf8').digest('hex')
  assert.equal(verifyLegacySignature(raw, signature, key), true)
  assert.equal(verifyLegacySignature(JSON.stringify(JSON.parse(raw)), signature, key), false)
})

test('a legacy signature of the wrong length is refused without throwing', () => {
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  assert.equal(verifyLegacySignature('{}', 'tooshort', key), false)
  assert.equal(verifyLegacySignature('{}', '', key), false)
})

test('a failed or reversed Paystack status never reads as success', () => {
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = key
  try {
    const provider = createPaystackProvider()
    for (const [raw, expected] of [
      ['failed', 'failed'],
      ['reversed', 'failed'],
      ['abandoned', 'abandoned'],
      ['ongoing', 'pending'],
      ['something-new', 'pending'],
    ] as const) {
      const body = JSON.stringify({ data: { reference: 'R', status: raw, amount: 100, currency: 'NGN', id: 1 } })
      const signature = createHmac('sha512', key).update(body, 'utf8').digest('hex')
      const parsed = provider.parseWebhook(body, signature)
      assert.ok(parsed.ok)
      if (parsed.ok) {
        assert.equal(parsed.value.status, expected, `${raw} should map to ${expected}`)
        // The amount the attempt was FOR is reported whatever became of it, and
        // both adapters agree on that. What stops a declined payment settling is
        // `status`, checked before the amount is ever compared.
        assert.equal(parsed.value.amount?.minor, 100)
      }
    }
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('an unrecognised status is treated as pending, not as a failure', () => {
  // Treating the unknown as a failure would release the held capacity on a
  // payment that may still succeed.
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = key
  try {
    const provider = createPaystackProvider()
    const body = JSON.stringify({ data: { reference: 'R', status: 'queued', amount: 100, currency: 'NGN', id: 2 } })
    const signature = createHmac('sha512', key).update(body, 'utf8').digest('hex')
    const parsed = provider.parseWebhook(body, signature)
    assert.ok(parsed.ok)
    if (parsed.ok) assert.equal(parsed.value.status, 'pending')
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

test('a non-NGN amount is not read as naira', () => {
  const key = 'sk_test_not-a-real-key-for-njs-tests'
  const saved = process.env.PAYSTACK_SECRET_KEY
  process.env.PAYSTACK_SECRET_KEY = key
  try {
    const provider = createPaystackProvider()
    const body = JSON.stringify({ data: { reference: 'R', status: 'success', amount: 100, currency: 'USD', id: 3 } })
    const signature = createHmac('sha512', key).update(body, 'utf8').digest('hex')
    const parsed = provider.parseWebhook(body, signature)
    assert.ok(parsed.ok)
    // Null rather than a figure, so the amount check in the service refuses it
    // instead of comparing dollars with naira.
    if (parsed.ok) assert.equal(parsed.value.amount, null)
  } finally {
    if (saved === undefined) delete process.env.PAYSTACK_SECRET_KEY
    else process.env.PAYSTACK_SECRET_KEY = saved
  }
})

// ---------------------------------------------------------------------------
// The modern signing scheme
// ---------------------------------------------------------------------------

test('the modern signature header parses into a timestamp and candidate signatures', () => {
  const parsed = parseModernSignatureHeader('t=1764691200,v1=key_1:abcdef,v1=key_2:123456')
  assert.ok(parsed)
  assert.equal(parsed!.timestamp, 1764691200)
  assert.equal(parsed!.signatures.length, 2, 'key rotation can present two')
  assert.equal(parsed!.signatures[0]!.keyId, 'key_1')
  assert.equal(parsed!.signatures[0]!.hex, 'abcdef')
})

test('a malformed modern header is rejected', () => {
  assert.equal(parseModernSignatureHeader(''), null)
  assert.equal(parseModernSignatureHeader('t=123'), null, 'no v1')
  assert.equal(parseModernSignatureHeader('v1=k:abc'), null, 'no timestamp')
  assert.equal(parseModernSignatureHeader('t=notanumber,v1=k:abc'), null)
})

test('the modern scheme signs the timestamp AND the body', () => {
  const secret = 'whsec_not-a-real-signing-secret-njs'
  const body = '{"event":"charge.success"}'
  const timestamp = 1764691200
  const correct = createHmac('sha512', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')

  assert.equal(
    verifyModernSignature(body, `t=${timestamp},v1=k:${correct}`, secret, timestamp),
    true,
  )
  // Signing the body alone must not verify: that is what makes the timestamp
  // binding, and what stops an old delivery being replayed with a new one.
  const bodyOnly = createHmac('sha512', secret).update(body, 'utf8').digest('hex')
  assert.equal(
    verifyModernSignature(body, `t=${timestamp},v1=k:${bodyOnly}`, secret, timestamp),
    false,
  )
})

test('a modern signature outside the tolerance is refused', () => {
  const secret = 'whsec_not-a-real-signing-secret-njs'
  const body = '{}'
  const timestamp = 1764691200
  const signature = createHmac('sha512', secret).update(`${timestamp}.${body}`, 'utf8').digest('hex')
  const header = `t=${timestamp},v1=k:${signature}`

  assert.equal(verifyModernSignature(body, header, secret, timestamp + 10), true)
  assert.equal(
    verifyModernSignature(body, header, secret, timestamp + MODERN_TOLERANCE_SECONDS + 1),
    false,
    'a replayed delivery from hours ago must not be accepted',
  )
})

test('key rotation: any matching v1 verifies', () => {
  const current = 'whsec_not-a-real-rotated-secret-njs'
  const body = '{}'
  const timestamp = 1764691200
  const good = createHmac('sha512', current).update(`${timestamp}.${body}`, 'utf8').digest('hex')
  const bad = 'f'.repeat(128)
  assert.equal(
    verifyModernSignature(body, `t=${timestamp},v1=old:${bad},v1=new:${good}`, current, timestamp),
    true,
  )
})

// ---------------------------------------------------------------------------
// The mock provider
// ---------------------------------------------------------------------------

test('the mock still enforces a signature, so the webhook path is exercised', () => {
  const provider = createMockPaymentProvider()
  const body = JSON.stringify({ providerRef: 'MOCK-X', outcome: 'succeeded' })
  assert.equal(provider.parseWebhook(body, null).ok, false)
  assert.equal(provider.parseWebhook(body, 'wrong').ok, false)
  // A webhook route that works without a signature in development is one
  // nobody notices is unauthenticated in production.
  assert.equal(provider.parseWebhook(body, mockSignature(body)).ok, false, 'unknown reference')
})

test('the mock settles only after an outcome is chosen', async () => {
  const provider = createMockPaymentProvider()
  provider.reset()
  const session = await provider.createSession({
    orderReference: 'NJS-D19-MOCK01',
    amount: money(5000),
    callbackUrl: 'https://njs.test/cb',
    guestEmail: 'g@example.test',
    description: 'x',
  })
  assert.ok(session.ok)
  const ref = session.value.providerRef

  const before = await provider.verify(ref)
  assert.ok(before.ok)
  assert.equal(before.value.status, 'pending')
  assert.equal(before.value.amount?.minor, 5000, 'the amount the attempt is for')

  provider.decide(ref, 'succeeded')
  const after = await provider.verify(ref)
  assert.ok(after.ok)
  assert.equal(after.value.status, 'succeeded')
  assert.equal(after.value.amount?.minor, 5000)
})

test('the mock does not revisit a settled transaction', async () => {
  const provider = createMockPaymentProvider()
  const session = await provider.createSession({
    orderReference: 'NJS-D19-MOCK02',
    amount: money(5000),
    callbackUrl: 'https://njs.test/cb',
    guestEmail: 'g@example.test',
    description: 'x',
  })
  assert.ok(session.ok)
  const ref = session.value.providerRef
  provider.decide(ref, 'failed')
  provider.decide(ref, 'succeeded')
  const result = await provider.verify(ref)
  assert.ok(result.ok)
  assert.equal(result.value.status, 'failed', 'a reviewer must not be able to un-fail a payment')
})

test('the mock refuses to refund a payment that never succeeded', async () => {
  const provider = createMockPaymentProvider()
  const session = await provider.createSession({
    orderReference: 'NJS-D19-MOCK03',
    amount: money(5000),
    callbackUrl: 'https://njs.test/cb',
    guestEmail: 'g@example.test',
    description: 'x',
  })
  assert.ok(session.ok)
  const result = await provider.refund({
    providerRef: session.value.providerRef,
    amount: money(5000),
    reason: 'test',
  })
  assert.equal(result.ok, false)
})

test('the mock refuses a zero or negative charge', async () => {
  const provider = createMockPaymentProvider()
  for (const minor of [0, -100]) {
    const result = await provider.createSession({
      orderReference: 'NJS-D19-MOCK04',
      amount: money(minor),
      callbackUrl: 'https://njs.test/cb',
      guestEmail: 'g@example.test',
      description: 'x',
    })
    assert.equal(result.ok, false)
  }
})

test('both adapters agree: a non-succeeded payment still reports its amount', async () => {
  // A caller that had to remember which adapter nulls the amount on failure
  // would eventually forget. What stops a declined payment being settled is
  // `status`, which the service checks before it compares any figure.
  const provider = createMockPaymentProvider()
  const session = await provider.createSession({
    orderReference: 'NJS-D19-MOCK05',
    amount: money(7500),
    callbackUrl: 'https://njs.test/cb',
    guestEmail: 'g@example.test',
    description: 'x',
  })
  assert.ok(session.ok)
  provider.decide(session.value.providerRef, 'failed')
  const verified = await provider.verify(session.value.providerRef)
  assert.ok(verified.ok)
  assert.equal(verified.value.status, 'failed')
  assert.equal(verified.value.amount?.minor, 7500)
})

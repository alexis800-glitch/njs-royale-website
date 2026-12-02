// Shared request handling for the ticketing routes.
//
// Every route needs the same five things, and writing them once means a new
// route cannot quietly omit one: a JSON reply that is never cached, a body-size
// limit, a same-origin check for anything a browser posts, a rate limit, and a
// client IP.
//
// Server-side only.

import { createHash } from 'node:crypto'
import type { ErrorCode, Result } from './types.ts'

/** An order is a few hundred bytes. Anything larger is refused unread. */
export const MAX_BODY_BYTES = 8 * 1024

export function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

/** Maps a domain error to the HTTP status that describes it. */
export function statusFor(code: ErrorCode): number {
  switch (code) {
    case 'TICKETING_DISABLED':
      return 404
    case 'EVENT_NOT_FOUND':
    case 'CATEGORY_NOT_FOUND':
    case 'ORDER_NOT_FOUND':
    case 'TICKET_NOT_FOUND':
      return 404
    case 'NOT_PERMITTED':
    // Fail-closed is a policy, not a fault: the gate is working exactly as
    // instructed, so this is a refusal rather than a server error.
    case 'OFFLINE_ADMISSION_NOT_PERMITTED':
      return 403
    case 'RATE_LIMITED':
      return 429
    case 'SOLD_OUT':
    case 'INSUFFICIENT_CAPACITY':
    case 'ORDER_ALREADY_PAID':
    case 'TICKET_ALREADY_REDEEMED':
    case 'TICKET_FULLY_ADMITTED':
      return 409
    case 'PAYMENT_PROVIDER_UNAVAILABLE':
    case 'STORAGE_UNAVAILABLE':
    case 'GATE_UNREACHABLE':
      return 503
    case 'PRICE_NOT_SET':
    case 'CAPACITY_NOT_SET':
    case 'LIVE_PAYMENTS_NOT_AUTHORISED':
      return 503
    default:
      return 400
  }
}

export function failureResponse(result: Result<unknown> & { errors?: Record<string, string> }): Response {
  if (result.ok) throw new Error('failureResponse called with a successful result')
  return json(statusFor(result.error.code), {
    ok: false,
    code: result.error.code,
    message: result.error.message,
    errors: result.errors ?? {},
  })
}

/**
 * Same-origin only, for anything a browser submits.
 *
 * A ticket order is submitted by our own page; a request from anywhere else is
 * either a mistake or a forgery. Refused before the body is read.
 *
 * Deliberately NOT applied to the webhook route: a provider's server is not
 * same-origin, and its authenticity comes from a signature instead.
 */
export function isSameOrigin(request: Request, host: string | null): boolean {
  const site = request.headers.get('sec-fetch-site')
  if (site && site !== 'same-origin') return false
  const origin = request.headers.get('origin')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** First address in the forwarding chain: the client Vercel saw. */
export function clientIp(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for')
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim()
    if (first) return first
  }
  return request.headers.get('x-real-ip')
}

export async function readJsonBody(
  request: Request,
): Promise<{ ok: true; value: Record<string, unknown>; raw: string } | { ok: false; response: Response }> {
  if (request.headers.get('content-type')?.includes('application/json') !== true) {
    return { ok: false, response: json(415, { ok: false, message: 'This request could not be accepted.' }) }
  }
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return { ok: false, response: json(413, { ok: false, message: 'That request was too large.' }) }
  }
  let raw: string
  try {
    raw = await request.text()
  } catch {
    return { ok: false, response: json(400, { ok: false, message: 'That request could not be read.' }) }
  }
  // Checked again: content-length can lie or be absent.
  if (raw.length > MAX_BODY_BYTES) {
    return { ok: false, response: json(413, { ok: false, message: 'That request was too large.' }) }
  }
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return { ok: true, value: parsed as Record<string, unknown>, raw }
  } catch {
    return { ok: false, response: json(400, { ok: false, message: 'That request could not be read.' }) }
  }
}

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

/**
 * Per-instance, in-memory rate limiting.
 *
 * ITS LIMITS, STATED PLAINLY. It is per serverless instance, so the effective
 * limit across a scaled deployment is this multiplied by however many instances
 * are warm. And `x-forwarded-for` is only trustworthy because Vercel sets it;
 * run anywhere that does not and a client could send its own.
 *
 * It is a backstop against a loop, not a security control. The real protections
 * are the same-origin rule, the server-side pricing, and the fact that a
 * payment has to actually succeed. A production deployment should put this in
 * the shared store or at the edge — on the open-decisions list.
 *
 * Locally every caller collapses to 'unknown', so a test suite exercising the
 * endpoints would exhaust one bucket. TICKETING_RATE_LIMIT_MAX raises it for
 * tests rather than tests being written around it.
 */
const DEFAULT_MAX = 30
const WINDOW_MS = 60_000

export function rateLimitMax(): number {
  const configured = Number(process.env.TICKETING_RATE_LIMIT_MAX)
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_MAX
}

const buckets = new Map<string, { count: number; resetAt: number }>()

export function rateLimit(key: string, now = Date.now()): { allowed: boolean; retryAfterSeconds: number } {
  const bucket = buckets.get(key)
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + WINDOW_MS })
    return { allowed: true, retryAfterSeconds: 0 }
  }
  bucket.count += 1
  if (bucket.count > rateLimitMax()) {
    return { allowed: false, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) }
  }
  return { allowed: true, retryAfterSeconds: 0 }
}

/** A bucket key that is not the raw IP, so nothing logs an address by accident. */
export function bucketKey(scope: string, ip: string | null): string {
  const hashed = createHash('sha256').update(`${scope}|${ip ?? 'unknown'}`).digest('hex').slice(0, 16)
  return `${scope}:${hashed}`
}

export function tooManyRequests(retryAfterSeconds: number): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      code: 'RATE_LIMITED',
      message: 'Too many attempts from this connection. Please wait a moment and try again.',
    }),
    {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        'retry-after': String(Math.max(1, retryAfterSeconds)),
      },
    },
  )
}

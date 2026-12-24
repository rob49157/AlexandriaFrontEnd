// When the Reader closes an open copy (src/utils/readerDeadline.js): a rental at
// its expiry, a review copy at its deadline, never an uploader's copy, and never
// later because this computer's clock was set back.
//
//   npm run test:deadline

import assert from 'node:assert/strict'
import { deadlineFor, remainingMs } from '../src/utils/readerDeadline.js'

let passed = 0
function test(name, fn) {
  fn()
  passed++
  console.log(`  ok  ${name}`)
}

const MIN = 60_000
const HOUR = 60 * MIN
const SERVER_NOW = Date.parse('2026-11-29T12:00:00.000Z')
const iso = (ms) => new Date(ms).toISOString()
const params = {
  expiry: iso(SERVER_NOW + 2 * HOUR),
  reviewEndsAt: iso(SERVER_NOW + 5 * HOUR),
  serverTime: iso(SERVER_NOW),
}
const ANCHOR = 1_000 // performance.now() when decrypt-params was asked

test('a rental closes at its expiry; a review copy at its review deadline; an upload never', () => {
  assert.deepEqual(deadlineFor('rental', params, ANCHOR), { wallMs: SERVER_NOW + 2 * HOUR, perfMs: ANCHOR + 2 * HOUR })
  assert.deepEqual(deadlineFor('librarian_review', params, ANCHOR), { wallMs: SERVER_NOW + 5 * HOUR, perfMs: ANCHOR + 5 * HOUR })
  assert.equal(deadlineFor('uploader', params, ANCHOR), null)
})

test('with honest clocks, both agree on the time left', () => {
  const d = deadlineFor('rental', params, ANCHOR)
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW + HOUR, perfNow: ANCHOR + HOUR }), HOUR)
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW + 2 * HOUR, perfNow: ANCHOR + 2 * HOUR }), 0)
})

test("setting the computer's clock back a day does not keep an expired rental open", () => {
  const d = deadlineFor('rental', params, ANCHOR)
  const dayBack = -24 * HOUR
  // Three hours of real reading later: the expiry (two hours) has passed.
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW + 3 * HOUR + dayBack, perfNow: ANCHOR + 3 * HOUR }), 0)
  // And the countdown shows the real time left, not the computer's.
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW + dayBack, perfNow: ANCHOR + 30 * MIN }), 90 * MIN)
})

test('a clock set forward only closes the copy early (the reader opens it again)', () => {
  const d = deadlineFor('rental', params, ANCHOR)
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW + 3 * HOUR, perfNow: ANCHOR }), 0)
})

test("a computer whose clock is wrong at open time still gets the server's countdown", () => {
  // The browser's Date.now() is 10 minutes slow; the server's time is what counts.
  const d = deadlineFor('rental', params, ANCHOR)
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW - 10 * MIN, perfNow: ANCHOR }), 2 * HOUR)
})

test('network delay only ever makes the countdown end early', () => {
  // decrypt-params took 3 s: the server stamped serverTime 3 s after the anchor.
  const late = { ...params, serverTime: iso(SERVER_NOW + 3_000) }
  const d = deadlineFor('rental', late, ANCHOR)
  assert.equal(d.perfMs, ANCHOR + 2 * HOUR - 3_000)
})

test('no serverTime: the computer clock alone; no or bad expiry: no deadline at all', () => {
  const d = deadlineFor('rental', { expiry: params.expiry }, ANCHOR)
  assert.equal(d.perfMs, null)
  assert.equal(remainingMs(d, { wallNow: SERVER_NOW, perfNow: 0 }), 2 * HOUR)
  assert.equal(deadlineFor('rental', { ...params, expiry: null }, ANCHOR), null)
  assert.equal(deadlineFor('rental', { ...params, expiry: 'not a date' }, ANCHOR), null)
  assert.equal(deadlineFor('librarian_review', { ...params, reviewEndsAt: undefined }, ANCHOR), null)
})

console.log(`\n${passed} passed`)

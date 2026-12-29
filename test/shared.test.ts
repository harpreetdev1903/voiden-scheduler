import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toCron, describeCron, calendarIntervals, ended, to24h, from24h, whenFromCron } from '../src/shared/cron.ts'
import { findVariables, findLinkedFiles } from '../src/shared/scan.ts'

test('toCron builds local-time cron', () => {
  assert.equal(toCron({ kind: 'daily', time: '09:00' }), '0 9 * * *')
  assert.equal(toCron({ kind: 'daily', time: '21:30' }), '30 21 * * *')
  assert.equal(toCron({ kind: 'weekly', days: [5, 1, 3], time: '09:00' }), '0 9 * * 1,3,5')
  assert.equal(toCron({ kind: 'hours', every: 6 }), '0 */6 * * *')
  assert.equal(toCron({ kind: 'minutes', every: 15 }), '*/15 * * * *')
  assert.equal(toCron({ kind: 'minutes', every: 1 }), '* * * * *')
  assert.throws(() => toCron({ kind: 'minutes', every: 7 }), /1, 2, 5, 10, 15, 20 or 30/)
  assert.equal(toCron({ kind: 'cron', expr: ' */15  * * * * ' }), '*/15 * * * *')
  assert.throws(() => toCron({ kind: 'cron', expr: '* * *' }), /5 fields/)
  assert.throws(() => toCron({ kind: 'daily', time: '25:00' }))
  assert.throws(() => toCron({ kind: 'weekly', days: [], time: '09:00' }), /at least one day/)
})

test('describeCron', () => {
  assert.equal(describeCron('0 9 * * *'), 'Daily 9:00 AM')
  assert.equal(describeCron('30 21 * * 1,3,5'), 'Mon, Wed, Fri 9:30 PM')
  assert.equal(describeCron('5 0 * * *'), 'Daily 12:05 AM')
  assert.equal(describeCron('0 12 * * *'), 'Daily 12:00 PM')
  assert.equal(describeCron('0 */6 * * *'), 'Every 6 hours')
  assert.equal(describeCron('0 */1 * * *'), 'Every hour')
  assert.equal(describeCron('*/15 * * * *'), 'Every 15 minutes')
  assert.equal(describeCron('* * * * *'), 'Every minute')
  assert.equal(describeCron('0 9 1 * *'), '0 9 1 * *')
})

test('calendarIntervals turns cron into launchd entries', () => {
  assert.deepEqual(calendarIntervals('0 9 * * *'), [{ Minute: 0, Hour: 9 }])
  assert.deepEqual(calendarIntervals('30 21 * * 1,3'), [{ Minute: 30, Hour: 21, Weekday: 1 }, { Minute: 30, Hour: 21, Weekday: 3 }])
  assert.deepEqual(calendarIntervals('0 */6 * * *'), [0, 6, 12, 18].map(Hour => ({ Minute: 0, Hour })))
  assert.deepEqual(calendarIntervals('*/15 * * * *'), [0, 15, 30, 45].map(Minute => ({ Minute })))
  assert.deepEqual(calendarIntervals('0 0 1 */3 *'), [1, 4, 7, 10].map(Month => ({ Minute: 0, Hour: 0, Day: 1, Month })))
  assert.deepEqual(calendarIntervals('0 8 * * 1-5'), [1, 2, 3, 4, 5].map(Weekday => ({ Minute: 0, Hour: 8, Weekday })))
  assert.deepEqual(calendarIntervals('0 8 * * 0,7'), [{ Minute: 0, Hour: 8, Weekday: 0 }], 'Sunday is 0 or 7')
  assert.deepEqual(calendarIntervals('* * * * *'), [{}], 'every minute')
  assert.throws(() => calendarIntervals('0 9 1 * 1'), /day of the month or a weekday/)
  assert.throws(() => calendarIntervals('60 * * * *'), /out of range/)
  assert.throws(() => calendarIntervals('0 9 * * mon'), /weekday field/)
  assert.throws(() => calendarIntervals('* 0-23 1-31 * *'), /too many/)
})

test('findVariables skips runtime and faker variables', () => {
  assert.deepEqual(findVariables('GET {{BASE_URL}}/x\nBearer {{ API_KEY }} {{BASE_URL}}'), ['API_KEY', 'BASE_URL'])
  assert.deepEqual(findVariables('{{$req.body}} {{$res.status}} {{$faker.name}} {{process.token}}'), [])
})

test('findLinkedFiles reads originalFile inside void blocks only', () => {
  const text = [
    'originalFile: outside.void',
    '```void',
    'type: linkedFile',
    'attrs:',
    '  originalFile: "shared/auth.void"',
    '```',
    '```void',
    'type: linkedBlock',
    'attrs:',
    "  originalFile: 'shared/headers.void'",
    '  blockUid: abc',
    '```',
    '```void',
    'type: linkedFile',
    'attrs:',
    '  originalFile: shared/auth.void',
    '```',
  ].join('\n')
  assert.deepEqual(findLinkedFiles(text), ['shared/auth.void', 'shared/headers.void'])
})

test('12-hour time pickers map to and from 24-hour HH:MM', () => {
  assert.equal(to24h(9, 0, 'AM'), '09:00')
  assert.equal(to24h(12, 5, 'AM'), '00:05')
  assert.equal(to24h(12, 0, 'PM'), '12:00')
  assert.equal(to24h(9, 30, 'PM'), '21:30')
  assert.deepEqual(from24h('00:05'), { hour: 12, minute: 5, ampm: 'AM' })
  assert.deepEqual(from24h('21:30'), { hour: 9, minute: 30, ampm: 'PM' })
})

test('a schedule has ended once its until date has fully passed (local time)', () => {
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h)
  assert.equal(ended(null, at(2026, 12, 24)), false)
  assert.equal(ended('2026-12-24', at(2026, 12, 24, 23)), false, 'runs all day on the until date')
  assert.equal(ended('2026-12-24', at(2026, 12, 25, 0)), true)
  assert.equal(ended('2026-12-31', at(2026, 12, 24)), false)
})

test('whenFromCron reverses toCron so the edit form opens on the same choice', () => {
  for (const w of [
    { kind: 'minutes', every: 15 }, { kind: 'minutes', every: 1 }, { kind: 'hours', every: 6 },
    { kind: 'daily', time: '09:00' }, { kind: 'weekly', days: [1, 3, 5], time: '21:30' },
  ] as const) assert.deepEqual(whenFromCron(toCron(w as any)), w)
  assert.deepEqual(whenFromCron('0 9 1 * *'), { kind: 'cron', expr: '0 9 1 * *' })
  assert.deepEqual(whenFromCron('*/7 * * * *'), { kind: 'cron', expr: '*/7 * * * *' })
})

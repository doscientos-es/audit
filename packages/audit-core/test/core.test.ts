import { describe, expect, it } from 'vitest'

import {
  diffAuditFields,
  parseAuditEvent,
  validateDefinedEvent,
  normalizeAuditQuery,
  type AuditEvent,
} from '../src'
const event: AuditEvent = {
  schemaVersion: 1,
  scope: 'tenant-a',
  actor: { kind: 'user', id: 'alice' },
  action: 'updated',
  entity: { type: 'tariff', id: '1' },
  source: 'web',
  outcome: 'success',
  changes: { price: { before: '100.00', after: '125.00' } },
}
describe('audit event contract', () => {
  it('records decimal strings losslessly', () => expect(parseAuditEvent(event)).toEqual(event))
  it('records an email without changes', () =>
    expect(
      parseAuditEvent({
        ...event,
        action: 'email.sent',
        changes: undefined,
        metadata: { template: 'offer', message_id: 'p-123' },
      }).metadata,
    ).toEqual({ template: 'offer', message_id: 'p-123' }))
  it('distinguishes an automated initiator from the affected entity', () =>
    expect(
      parseAuditEvent({ ...event, actor: { kind: 'ai', id: 'lia' }, onBehalfOf: 'alice' })
        .onBehalfOf,
    ).toBe('alice'))
  it.each([
    { actor: { kind: 'unknown', id: 'alice' } },
    { actor: { kind: 'user' } },
    { onBehalfOf: 'bob' },
    { metadata: { password: 'a' } },
    { metadata: { nested: {} } },
    { metadata: { size: Infinity } },
    { metadata: { size: 'x'.repeat(513) } },
    { changes: { price: { before: 1, after: 1 } } },
    { changes: { price: {} } },
    { schemaVersion: 2 },
    { scope: '' },
    { unexpected: 'x' },
  ])('rejects invalid input %#', (patch) =>
    expect(() => parseAuditEvent({ ...event, ...patch })).toThrow(),
  )
  it('requires explicit domain allowlist', () => {
    expect(() => validateDefinedEvent(event, { action: 'updated', entityType: 'tariff' })).toThrow()
    expect(
      validateDefinedEvent(event, {
        action: 'updated',
        entityType: 'tariff',
        changeFields: ['price'],
      }),
    ).toEqual(event)
  })
  it('does not store unrelated values or unchanged fields', () =>
    expect(
      diffAuditFields(
        { price: '1', note: 'x', secret: 'a' },
        { price: '2', note: 'x', secret: 'b' },
        ['price', 'note'],
      ),
    ).toEqual({ price: { before: '1', after: '2' } }))
  it('distinguishes absent from null', () => {
    expect(diffAuditFields({}, { price: null }, ['price'])).toEqual({ price: { after: null } })
    expect(diffAuditFields({ price: null }, null, ['price'])).toEqual({ price: { before: null } })
  })
  it('validates pagination', () => {
    expect(normalizeAuditQuery({ scope: 'a' }).limit).toBe(50)
    expect(() => normalizeAuditQuery({ scope: 'a', limit: 101 })).toThrow()
    expect(() => normalizeAuditQuery({ scope: 'a', entityId: '1' })).toThrow()
    expect(() => normalizeAuditQuery({ scope: 'a', from: 'invalid' })).toThrow()
  })
})

describe('pre-release hardening', () => {
  it('records only a marker for confidential long scalar changes', () => {
    const changes = diffAuditFields(
      { notes: 'before' },
      { notes: 'secret '.repeat(5000) },
      [],
      ['notes'],
    )
    expect(changes).toEqual({ notes: { changed: true } })
    expect(
      validateDefinedEvent(
        { ...event, changes },
        { action: 'updated', entityType: 'tariff', changeOnlyFields: ['notes'] },
      ).changes,
    ).toEqual(changes)
    expect(() =>
      validateDefinedEvent(
        { ...event, changes: { notes: { after: 'sensitive' } } },
        { action: 'updated', entityType: 'tariff', changeOnlyFields: ['notes'] },
      ),
    ).toThrow()
    expect(() =>
      parseAuditEvent({ ...event, changes: { notes: { changed: true, after: 'sensitive' } } }),
    ).toThrow()
  })
  it('requires decimal strings for configured money fields', () => {
    const definition = {
      action: 'updated',
      entityType: 'tariff',
      changeFields: ['price'],
      decimalFields: ['price'],
    }
    expect(validateDefinedEvent(event, definition)).toEqual(event)
    expect(() =>
      validateDefinedEvent({ ...event, changes: { price: { after: 125 } } }, definition),
    ).toThrow()
    expect(() =>
      validateDefinedEvent({ ...event, changes: { price: { after: '1e2' } } }, definition),
    ).toThrow()
  })
  it('defaults to own and rejects invalid views and null limits', () => {
    expect(normalizeAuditQuery({ scope: 'a' }).view).toBe('own')
    expect(normalizeAuditQuery({ scope: 'a', view: 'team' }).view).toBe('team')
    expect(() => normalizeAuditQuery({ scope: 'a', view: 'all' } as never)).toThrow()
    expect(() => normalizeAuditQuery({ scope: 'a', limit: null } as never)).toThrow()
  })
  it('rejects invalid dates and reverse microsecond intervals', () => {
    expect(() => normalizeAuditQuery({ scope: 'a', from: '2025-02-30T12:00:00Z' })).toThrow()
    expect(() =>
      normalizeAuditQuery({
        scope: 'a',
        from: '2025-01-01T00:00:00.123456Z',
        until: '2025-01-01T00:00:00.123455Z',
      }),
    ).toThrow()
    expect(normalizeAuditQuery({ scope: 'a', from: '2024-02-29T12:00:00Z' }).from).toBeTruthy()
  })
})

it('uses Unicode code points and rejects control characters consistently', () => {
  expect(parseAuditEvent({ ...event, metadata: { memo: '🚚'.repeat(512) } }).metadata?.memo).toBe(
    '🚚'.repeat(512),
  )
  expect(() => parseAuditEvent({ ...event, metadata: { memo: '🚚'.repeat(513) } })).toThrow()
  expect(() => parseAuditEvent({ ...event, metadata: { memo: 'a\u0085b' } })).toThrow()
})

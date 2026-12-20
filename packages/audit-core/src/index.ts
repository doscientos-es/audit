/** Audit values are deliberately flat, bounded and JSON-safe. Use decimal strings for money. */
export type AuditValue = string | number | boolean | null
export type AuditFields = Readonly<Record<string, AuditValue>>
export type AuditChange =
  | Readonly<{ before?: AuditValue; after?: AuditValue; changed?: never }>
  | Readonly<{ changed: true; before?: never; after?: never }>
export type AuditChanges = Readonly<Record<string, AuditChange>>
export type AuditActor =
  | { kind: 'user'; id: string }
  | { kind: 'service' | 'automation' | 'ai' | 'mcp'; id: string }
  | { kind: 'unknown'; id?: never }
export type AuditSource =
  | 'web'
  | 'mobile'
  | 'api'
  | 'database'
  | 'job'
  | 'mcp'
  | 'ai'
  | 'integration'
export type AuditOutcome = 'success' | 'failure' | 'denied'
export interface AuditEvent {
  schemaVersion: 1
  scope: string
  actor: AuditActor
  /** Verified human on whose behalf a service acted; not the affected record. */
  onBehalfOf?: string
  action: string
  entity: { type: string; id: string }
  source: AuditSource
  outcome: AuditOutcome
  requestId?: string
  idempotencyKey?: string
  location?: string
  changes?: AuditChanges
  metadata?: AuditFields
}
export interface StoredAuditEvent extends AuditEvent {
  id: string
  occurredAt: string
}
export interface AuditDefinition {
  action: string
  entityType: string
  changeFields?: readonly string[]
  /** Only record that the field changed; never store the values. */
  changeOnlyFields?: readonly string[]
  /** Subset of changeFields, exact decimal strings or null. */
  decimalFields?: readonly string[]
  metadataFields?: readonly string[]
}
export interface AuditCursor {
  occurredAt: string
  id: string
}
export type AuditAccess = 'none' | 'own' | 'team'
export type AuditView = 'own' | 'team'
export interface AuditQuery {
  scope: string
  /** Defaults to own, including for managers. Team always requires extra authorization. */
  view?: AuditView
  entityType?: string
  entityId?: string
  actorId?: string
  personId?: string
  location?: string
  source?: AuditSource
  action?: string
  outcome?: AuditOutcome
  requestId?: string
  from?: string
  until?: string
  cursor?: AuditCursor
  limit?: number
}
export interface AuditPage {
  events: StoredAuditEvent[]
  nextCursor: AuditCursor | null
}
export interface AuditWriter {
  append(event: AuditEvent): Promise<string>
}
export interface AuditReader {
  getAccess(scope: string): Promise<AuditAccess>
  list(query: AuditQuery): Promise<AuditPage>
}

export class AuditValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuditValidationError'
  }
}
const keyPattern = /^[a-z][a-z0-9_.-]{0,79}$/
const forbidden =
  /(?:password|passwd|secret|token|authorization|cookie|credential|private.?key|api.?key|session|signature|body|content)/i
const sources: readonly AuditSource[] = [
  'web',
  'mobile',
  'api',
  'database',
  'job',
  'mcp',
  'ai',
  'integration',
]
const outcomes: readonly AuditOutcome[] = ['success', 'failure', 'denied']
const kinds = ['user', 'service', 'automation', 'ai', 'mcp', 'unknown'] as const
const fail = (message: string): never => {
  throw new AuditValidationError(message)
}
function object(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    return fail('Expected plain object')
  return value as Record<string, unknown>
}
function exact(value: Record<string, unknown>, keys: readonly string[]) {
  for (const key of Object.keys(value)) if (!keys.includes(key)) fail('Unexpected audit property')
}
function identifier(value: unknown, name: string, maximum = 160): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    [...value].length > maximum ||
    /[\p{Cc}\p{Cs}]/u.test(value)
  )
    return fail('Invalid ' + name)
  return value
}
function key(value: unknown): string {
  if (typeof value !== 'string' || !keyPattern.test(value) || forbidden.test(value))
    return fail('Invalid or sensitive audit field')
  return value
}
function code(value: unknown): string {
  if (typeof value !== 'string' || !keyPattern.test(value)) return fail('Invalid audit code')
  return value
}
function scalar(value: unknown): AuditValue {
  if (value === null || typeof value === 'boolean') return value
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= Number.MAX_SAFE_INTEGER
  )
    return value
  if (typeof value === 'string' && [...value].length <= 512 && !/[\p{Cc}\p{Cs}]/u.test(value))
    return value
  return fail('Invalid or oversized audit value')
}
function map<T>(input: unknown, parse: (value: unknown) => T): Record<string, T> {
  const entries = Object.entries(object(input))
  if (entries.length > 32) fail('Too many audit fields')
  return Object.fromEntries(entries.map(([name, value]) => [key(name), parse(value)]))
}
function change(input: unknown): AuditChange {
  const item = object(input)
  if (Object.hasOwn(item, 'changed')) {
    exact(item, ['changed'])
    if (item.changed !== true) fail('Invalid change marker')
    return { changed: true }
  }
  exact(item, ['before', 'after'])
  const result: { before?: AuditValue; after?: AuditValue } = {}
  if (Object.hasOwn(item, 'before')) result.before = scalar(item.before)
  if (Object.hasOwn(item, 'after')) result.after = scalar(item.after)
  if (!Object.hasOwn(result, 'before') && !Object.hasOwn(result, 'after'))
    fail('Empty audit change')
  if (
    Object.hasOwn(result, 'before') &&
    Object.hasOwn(result, 'after') &&
    result.before === result.after
  )
    fail('No-op audit change')
  return result
}
function optionalId(input: Record<string, unknown>, name: string): string | undefined {
  return input[name] === undefined ? undefined : identifier(input[name], name)
}
/** Validate untrusted transport data; authorization must still happen at the persistence boundary. */
export function parseAuditEvent(input: unknown): AuditEvent {
  const v = object(input)
  exact(v, [
    'schemaVersion',
    'scope',
    'actor',
    'onBehalfOf',
    'action',
    'entity',
    'source',
    'outcome',
    'requestId',
    'idempotencyKey',
    'location',
    'changes',
    'metadata',
  ])
  if (v.schemaVersion !== 1) fail('Unsupported audit version')
  const a = object(v.actor)
  exact(a, ['kind', 'id'])
  if (!kinds.includes(a.kind as AuditActor['kind'])) fail('Invalid actor kind')
  if (a.kind === 'unknown' && a.id !== undefined) fail('Unknown actor must not have an ID')
  const actor =
    a.kind === 'unknown'
      ? { kind: 'unknown' as const }
      : ({ kind: a.kind, id: identifier(a.id, 'actor ID') } as AuditActor)
  const e = object(v.entity)
  exact(e, ['type', 'id'])
  if (!sources.includes(v.source as AuditSource) || !outcomes.includes(v.outcome as AuditOutcome))
    fail('Invalid event classification')
  const result: AuditEvent = {
    schemaVersion: 1,
    scope: identifier(v.scope, 'scope'),
    actor,
    action: code(v.action),
    entity: { type: code(e.type), id: identifier(e.id, 'entity ID') },
    source: v.source as AuditSource,
    outcome: v.outcome as AuditOutcome,
  }
  for (const name of ['onBehalfOf', 'requestId', 'idempotencyKey', 'location'] as const) {
    const value = optionalId(v, name)
    if (value !== undefined) result[name] = value
  }
  if (result.onBehalfOf && (actor.kind === 'user' || actor.kind === 'unknown'))
    fail('Delegation requires service actor')
  if (v.changes !== undefined) result.changes = map(v.changes, change)
  if (v.metadata !== undefined) result.metadata = map(v.metadata, scalar)
  if (new TextEncoder().encode(JSON.stringify(result)).length > 16384) fail('Audit event too large')
  return result
}
function allow(fields: readonly string[] | undefined): Set<string> {
  if ((fields?.length ?? 0) > 32) fail('Too many allowed fields')
  const result = new Set((fields ?? []).map(key))
  if (result.size !== (fields?.length ?? 0)) fail('Duplicate audit field')
  return result
}
export function validateAuditDefinition(definition: AuditDefinition): AuditDefinition {
  code(definition.action)
  code(definition.entityType)
  const values = allow(definition.changeFields)
  const markers = allow(definition.changeOnlyFields)
  const decimals = allow(definition.decimalFields)
  allow(definition.metadataFields)
  if (values.size + markers.size > 32) fail('Too many change fields')
  for (const field of markers) if (values.has(field)) fail('Conflicting change field modes')
  for (const field of decimals) if (!values.has(field)) fail('Decimal field requires value capture')
  return definition
}
function decimal(value: AuditValue | undefined): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value))
  )
}
/** Reject fields that are not explicitly approved by the domain. */
export function validateDefinedEvent(input: unknown, definition: AuditDefinition): AuditEvent {
  const event = parseAuditEvent(input)
  if (event.action !== definition.action || event.entity.type !== definition.entityType)
    fail('Audit definition mismatch')
  validateAuditDefinition(definition)
  const changes = allow(definition.changeFields),
    markers = allow(definition.changeOnlyFields),
    decimals = allow(definition.decimalFields),
    metadata = allow(definition.metadataFields)
  for (const [name, change] of Object.entries(event.changes ?? {})) {
    if (change.changed === true) {
      if (!markers.has(name)) fail('Change marker not allowed')
    } else {
      if (!changes.has(name)) fail('Change field not allowed')
      if (decimals.has(name) && (!decimal(change.before) || !decimal(change.after)))
        fail('Decimal value must be a string')
    }
  }
  for (const name of Object.keys(event.metadata ?? {}))
    if (!metadata.has(name)) fail('Metadata field not allowed')
  return event
}
/** Project only explicitly approved fields, retaining null vs absent and suppressing no-ops. */
export function diffAuditFields(
  before: Readonly<Record<string, unknown>> | null,
  after: Readonly<Record<string, unknown>> | null,
  fields: readonly string[],
  changeOnlyFields: readonly string[] = [],
): AuditChanges {
  const output: Record<string, AuditChange> = Object.create(null) as Record<string, AuditChange>
  const valueFields = allow(fields)
  const markers = allow(changeOnlyFields)
  if (valueFields.size + markers.size > 32) fail('Too many change fields')
  for (const field of markers) {
    if (valueFields.has(field)) fail('Conflicting change field modes')
    const hasBefore = before !== null && Object.hasOwn(before, field)
    const hasAfter = after !== null && Object.hasOwn(after, field)
    // Scalar comparison only; structured field diffs belong to the database/domain.
    if (
      hasBefore !== hasAfter ||
      (hasBefore && hasAfter && !Object.is(before[field], after[field]))
    ) {
      if (
        (hasBefore && typeof before[field] === 'object' && before[field] !== null) ||
        (hasAfter && typeof after[field] === 'object' && after[field] !== null)
      )
        fail('Marker diff requires scalar values')
      output[field] = { changed: true }
    }
  }
  for (const field of valueFields) {
    const hasBefore = before !== null && Object.hasOwn(before, field)
    const hasAfter = after !== null && Object.hasOwn(after, field)
    const old = hasBefore ? scalar(before[field]) : undefined
    const next = hasAfter ? scalar(after[field]) : undefined
    if ((!hasBefore && !hasAfter) || (hasBefore && hasAfter && old === next)) continue
    output[field] = {
      ...(old !== undefined ? { before: old } : {}),
      ...(next !== undefined ? { after: next } : {}),
    }
  }
  return output
}
export function parseStoredAuditEvent(input: unknown): StoredAuditEvent {
  const row = object(input)
  const { id, occurredAt, ...event } = row
  return {
    ...parseAuditEvent(event),
    id: identifier(id, 'event ID'),
    occurredAt: timestamp(occurredAt),
  }
}
export function normalizeAuditScope(scope: unknown): string {
  return identifier(scope, 'scope')
}
export function parseAuditAccess(value: unknown): AuditAccess {
  if (value !== 'none' && value !== 'own' && value !== 'team') return fail('Invalid audit access')
  return value
}
function timestamp(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    return fail('Invalid timestamp')
  // Date.parse normalizes impossible dates (e.g. February 30); validate calendar components.
  const year = Number(value.slice(0, 4)),
    month = Number(value.slice(5, 7)),
    day = Number(value.slice(8, 10))
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > (days[month - 1] ?? 0) ||
    Number(value.slice(11, 13)) > 23 ||
    Number(value.slice(14, 16)) > 59 ||
    Number(value.slice(17, 19)) > 59
  )
    return fail('Invalid timestamp')
  return value
}
function microtime(timestamp: string): bigint {
  const fraction = /\.(\d{1,6})/.exec(timestamp)?.[1] ?? ''
  return BigInt(Date.parse(timestamp)) * 1000n + BigInt(fraction.padEnd(6, '0').slice(3))
}
export function normalizeAuditQuery(input: AuditQuery): AuditQuery & { limit: number } {
  const v = object(input)
  exact(v, [
    'scope',
    'view',
    'entityType',
    'entityId',
    'actorId',
    'personId',
    'location',
    'source',
    'action',
    'outcome',
    'requestId',
    'from',
    'until',
    'cursor',
    'limit',
  ])
  const q: AuditQuery & { limit: number } = {
    scope: normalizeAuditScope(v.scope),
    view: v.view === undefined ? 'own' : (v.view as AuditView),
    limit: v.limit === undefined ? 50 : (v.limit as number),
  }
  if (q.view !== 'own' && q.view !== 'team') fail('Invalid audit view')
  if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > 100)
    fail('Limit must be between 1 and 100')
  for (const name of ['entityId', 'actorId', 'personId', 'location', 'requestId'] as const) {
    const x = optionalId(v, name)
    if (x !== undefined) q[name] = x
  }
  for (const name of ['entityType', 'action'] as const)
    if (v[name] !== undefined) q[name] = code(v[name])
  if (q.entityId && !q.entityType) fail('Entity ID requires entity type')
  if (v.source !== undefined) {
    if (!sources.includes(v.source as AuditSource)) fail('Invalid source')
    q.source = v.source as AuditSource
  }
  if (v.outcome !== undefined) {
    if (!outcomes.includes(v.outcome as AuditOutcome)) fail('Invalid outcome')
    q.outcome = v.outcome as AuditOutcome
  }
  if (v.from !== undefined) q.from = timestamp(v.from)
  if (v.until !== undefined) q.until = timestamp(v.until)
  if (q.from && q.until && microtime(q.from) > microtime(q.until)) fail('Invalid date range')
  if (v.cursor !== undefined) {
    const c = object(v.cursor)
    exact(c, ['occurredAt', 'id'])
    q.cursor = { occurredAt: timestamp(c.occurredAt), id: identifier(c.id, 'cursor ID') }
  }
  return q
}

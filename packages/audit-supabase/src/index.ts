import {
  normalizeAuditQuery,
  normalizeAuditScope,
  parseAuditAccess,
  parseStoredAuditEvent,
  type AuditReader,
  type AuditQuery,
} from '@doscientos/audit-core'

/** Narrow, structural RPC transport; pass a generated Supabase client via a typed closure. */
export type AuditListArgs = {
  p_scope: string
  p_view: 'own' | 'team'
  p_entity_type?: string
  p_entity_id?: string
  p_actor_id?: string
  p_person_id?: string
  p_location?: string
  p_source?: string
  p_action?: string
  p_outcome?: string
  p_request_id?: string
  p_from?: string
  p_until?: string
  p_cursor_at?: string
  p_cursor_id?: string
  p_limit: number
}
export type AuditReadRpc = (
  ...request:
    | [name: 'doscientos_audit_list', args: AuditListArgs]
    | [name: 'doscientos_audit_access', args: { p_scope: string }]
) => PromiseLike<{ data: unknown; error: unknown }>
export class AuditPersistenceError extends Error {
  constructor(operation: 'append' | 'list' | 'access') {
    super('Audit ' + operation + ' failed')
    this.name = 'AuditPersistenceError'
  }
}
export class AuditPermissionError extends Error {
  constructor() {
    super('Audit access denied')
    this.name = 'AuditPermissionError'
  }
}
function checkError(error: unknown, operation: 'list' | 'access') {
  if (!error) return
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '42501')
    throw new AuditPermissionError()
  throw new AuditPersistenceError(operation)
}
export function createAuditReader(rpc: AuditReadRpc): AuditReader {
  async function invoke(...request: Parameters<AuditReadRpc>) {
    const operation = request[0] === 'doscientos_audit_list' ? 'list' : 'access'
    let result: Awaited<ReturnType<AuditReadRpc>>
    try {
      result = await rpc(...request)
    } catch {
      throw new AuditPersistenceError(operation)
    }
    if (!result || typeof result !== 'object') throw new AuditPersistenceError(operation)
    checkError(result.error, operation)
    return result.data
  }
  return {
    async getAccess(scope) {
      const data = await invoke('doscientos_audit_access', { p_scope: normalizeAuditScope(scope) })
      return parseAuditAccess(data)
    },
    async list(input: AuditQuery) {
      const q = normalizeAuditQuery(input)
      const data = await invoke('doscientos_audit_list', {
        p_scope: q.scope,
        p_view: q.view ?? 'own',
        p_limit: q.limit + 1,
        ...(q.entityType ? { p_entity_type: q.entityType } : {}),
        ...(q.entityId ? { p_entity_id: q.entityId } : {}),
        ...(q.actorId ? { p_actor_id: q.actorId } : {}),
        ...(q.personId ? { p_person_id: q.personId } : {}),
        ...(q.location ? { p_location: q.location } : {}),
        ...(q.source ? { p_source: q.source } : {}),
        ...(q.action ? { p_action: q.action } : {}),
        ...(q.outcome ? { p_outcome: q.outcome } : {}),
        ...(q.requestId ? { p_request_id: q.requestId } : {}),
        ...(q.from ? { p_from: q.from } : {}),
        ...(q.until ? { p_until: q.until } : {}),
        ...(q.cursor ? { p_cursor_at: q.cursor.occurredAt, p_cursor_id: q.cursor.id } : {}),
      })
      if (!Array.isArray(data) || data.length > q.limit + 1) throw new AuditPersistenceError('list')
      const parsed = data.map(parseStoredAuditEvent)
      if (parsed.some((event) => event.scope !== q.scope)) throw new AuditPersistenceError('list')
      const events = parsed.slice(0, q.limit)
      const last = events.at(-1)
      return {
        events,
        nextCursor:
          parsed.length > q.limit && last ? { occurredAt: last.occurredAt, id: last.id } : null,
      }
    },
  }
}

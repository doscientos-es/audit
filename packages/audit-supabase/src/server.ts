import {
  validateDefinedEvent,
  validateAuditDefinition,
  parseAuditEvent,
  type AuditDefinition,
  type AuditWriter,
} from '@doscientos/audit-core'

import { AuditPersistenceError } from './index'
export type AuditJson =
  | string
  | number
  | boolean
  | null
  | AuditJson[]
  | { [key: string]: AuditJson | undefined }
export type AuditWriteRpc = (
  name: 'doscientos_audit_append',
  args: { p_event: AuditJson },
) => PromiseLike<{ data: unknown; error: unknown }>

/**
 * Server-only: use a dedicated service-role client without a user session.
 * The application must derive actor/scope/source from verified context, not a request payload.
 */
export function createAuditWriter(
  rpc: AuditWriteRpc,
  definitions: readonly AuditDefinition[],
): AuditWriter {
  if (typeof window !== 'undefined') throw new Error('Audit writer is server-only')
  const catalog = new Map<string, AuditDefinition>()
  for (const definition of definitions) {
    validateAuditDefinition(definition)
    const key = JSON.stringify([definition.entityType, definition.action])
    if (catalog.has(key)) throw new Error('Duplicate audit definition')
    catalog.set(key, {
      ...definition,
      changeFields: [...(definition.changeFields ?? [])],
      changeOnlyFields: [...(definition.changeOnlyFields ?? [])],
      decimalFields: [...(definition.decimalFields ?? [])],
      metadataFields: [...(definition.metadataFields ?? [])],
    })
  }
  return {
    async append(input) {
      const parsed = parseAuditEvent(input)
      const definition = catalog.get(JSON.stringify([parsed.entity.type, parsed.action]))
      if (!definition) throw new Error('Unregistered audit event')
      const event = validateDefinedEvent(parsed, definition)
      let result: Awaited<ReturnType<AuditWriteRpc>>
      try {
        result = await rpc('doscientos_audit_append', {
          p_event: JSON.parse(JSON.stringify(event)) as AuditJson,
        })
      } catch {
        throw new AuditPersistenceError('append')
      }
      if (!result || typeof result !== 'object') throw new AuditPersistenceError('append')
      const { data, error } = result
      if (
        error ||
        typeof data !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data)
      )
        throw new AuditPersistenceError('append')
      return data
    },
  }
}

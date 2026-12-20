# @doscientos/audit-core

Contratos de auditoría independientes del proveedor. `parseAuditEvent` valida datos; `validateDefinedEvent` limita al catálogo de dominio; `diffAuditFields` genera solo cambios relevantes. `AuditWriter` y `AuditReader` permiten sustituir la persistencia.

```ts
import { diffAuditFields, validateDefinedEvent } from '@doscientos/audit-core'

const definition = { action: 'updated', entityType: 'tariff', changeFields: ['price'] }
const event = validateDefinedEvent(
  {
    schemaVersion: 1,
    scope: 'company-1',
    actor: { kind: 'user', id: 'verified-user-id' },
    action: 'updated',
    entity: { type: 'tariff', id: 'tariff-1' },
    source: 'web',
    outcome: 'success',
    changes: diffAuditFields({ price: '12.30' }, { price: '13.50' }, ['price']),
  },
  definition,
)
```

Configurar decimalFields para importes exactos, y changeOnlyFields para no guardar valores confidenciales o largos. AuditReader expone getAccess y list con vista own/team, filtros y cursores. La identidad y scope deben obtenerse de un contexto autorizado en servidor; validar un evento no autentica a su autor. No usar payloads completos ni secretos. Consultar [guía de integración](https://github.com/doscientos-es/audit/blob/main/docs/INTEGRATION.md).

## Licencia

[Software propietario](./LICENSE). Solicita autorización previa por escrito para usar el paquete a [dev@doscientos.es](mailto:dev@doscientos.es).

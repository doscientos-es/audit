# Integración

## 1. Migración y permisos

Copiar la versión de SQL del paquete a una migración de la aplicación con timestamp propio. No ejecutar automáticamente en postinstall. Requiere Supabase con roles anon/authenticated/service_role y auth.uid(). No exponer audit_private en la Data API. Las tablas permanecen en esquema privado, RLS activa y sin grants de escritura para roles de aplicación.

Definir eventos en una segunda migración. Cada registro autoriza exclusivamente los campos y su modalidad: valor anterior/nuevo, marcador sin valores, o decimal exacto. El catálogo solo es editable por el migrador.

### Permisos estándar: mi actividad y actividad del equipo

La app solo traduce su membresía/permiso actual a tres niveles: `none`, `own`, `team`. La librería impone el ámbito de lectura de forma central y segura:

- `none`: sin acceso.
- `own`: solo actor humano propio o acciones delegadas verificadas en su nombre.
- `team`: permite solicitar explícitamente el historial del ámbito, incluyendo servicios/automatizaciones. La vista por defecto sigue siendo propia.
- Un segundo hook de dominio restringe eventos concretos (centros, expedientes, RRHH, etc.) en ambas vistas. Ambos hooks deniegan por defecto. Los permisos actuales se evalúan en cada RPC; no confiar en permisos almacenados en el frontend.

Ejemplo sintético con membresías `public.memberships(user_id, tenant_id, active, can_audit_team)`; adaptar a los roles y políticas actuales de cada app:

```sql
insert into audit_private.definitions(entity_type, action, change_fields, metadata_fields, change_only_fields, decimal_fields) values
 ('tariff','created',array['price'],'{}','{}',array['price']),
 ('tariff','updated',array['price'],'{}','{}',array['price']),
 ('tariff','deleted',array['price'],'{}','{}',array['price']),
 ('lead','email.sent','{}',array['template','message_id'],'{}','{}'),
 ('lead','email.failed','{}',array['template','reason_code'],'{}','{}'),
 ('lead','updated',array['status','owner_id'],'{}',array['notes'],'{}'),
 ('document','exported','{}',array['format','count'],'{}','{}');

create or replace function audit_private.access_level(p_scope text)
returns text language sql stable security definer set search_path = '' as $$
 select case
   when exists (select 1 from public.memberships m
      where m.user_id=auth.uid() and m.tenant_id::text=p_scope and m.active and m.can_audit_team)
     then 'team'
   when exists (select 1 from public.memberships m
      where m.user_id=auth.uid() and m.tenant_id::text=p_scope and m.active)
     then 'own'
   else 'none' end;
$$;

-- Solo para este ejemplo: entidades no sensibles, visibles a toda la empresa.
-- Si existen permisos de entidad/centro, añadirlos aquí.
create or replace function audit_private.can_read_event(
 p_scope text, p_entity_type text, p_entity_id text, p_actor_id text, p_action text, p_actor_kind text,
 p_person_id text, p_location text, p_source text, p_view text
) returns boolean language sql stable security definer set search_path = '' as $$
 select p_entity_type in ('tariff','lead');
$$;
```

El ejemplo excluye documentos. En LEX comprobar permiso por expediente; en SACMA aplicar los permisos laborales y operativos de la aplicación. Nunca asumir que ser autor de un evento concede acceso al registro afectado. Un manager de un subconjunto (p.ej. centro) podrá obtener `team`, pero el segundo hook debe restringir ese subconjunto. Ni el cliente ni el filtro pueden ampliar los permisos. Indexar las tablas de membresía y visibilidad.

## 2. Capture transactional mutations

For a tenant-scoped table with immutable tenant_id and id, attach the trigger in the same migration after defining all three operations:

```sql
create trigger audit_tariffs
after insert or update or delete on public.tariffs
for each row execute function audit_private.capture_row('tariff','tenant_id','id');
```

Add an optional fourth trigger argument (for example center_id) to record the logical location from the row, not GPS. If moving between centers matters, also allowlist that column to retain both values.

A single-company table should have a stable non-null scope column, e.g. a generated column with a deployment-specific constant. The trigger refuses scope/ID changes: represent actual transfers as explicit business operations with authorized audit events in the appropriate scopes. It generates `created/updated/deleted`, skips updates without a change to allowed fields, and records only those columns. `auth.uid()` identifies an authenticated JWT user; when absent the actor is explicitly unknown, never attributed to a random admin. Use authenticated server client for user mutations where possible. If a business job requires precise service attribution, use a domain-owned database function that performs mutation and calls `audit_private.append` atomically; avoid duplicate trigger + explicit event for the same action. The append function is not granted to client roles. A security-definer domain function must separately verify authorization and generate its own event; never expose generic append or caller-controlled actor.

For money or high-precision numeric values, configure `decimal_fields` as a subset of `change_fields`; capture automatically serializes values as exact SQL decimal strings (including null distinction), and explicit events must send decimal strings. For fields whose content is not needed (long notes, summaries), use `change_only_fields`: the event stores only `{changed:true}`. Sensitive keys remain forbidden. Never add raw secrets or document contents to the catalog. Trigger rejects nested or oversized values if they are configured for value capture; all such failures roll back the mutation. Configure markers for potentially long fields rather than truncating silently. Inserts/deletes with zero fields still log the record reference; updates with zero fields never log.

## 3. Explicit events (server)

Regenerate Supabase types after migration. Use a dedicated privileged client (no end-user bearer or browser key) only on the server:

```ts
import { createAuditWriter } from '@doscientos/audit-supabase/server'
const audit = createAuditWriter((name, args) => adminSupabase.rpc(name, args), [
  { entityType: 'lead', action: 'email.sent', metadataFields: ['template', 'message_id'] },
])

// After checking business permission and deriving scope/actor from verified context,
// and only after the email provider accepted the idempotent operation:
await audit.append({
  schemaVersion: 1,
  scope: verifiedContext.tenantId,
  actor: { kind: 'user', id: verifiedContext.userId },
  action: 'email.sent',
  entity: { type: 'lead', id: verifiedLead.id },
  source: 'api',
  outcome: 'success',
  requestId: operation.id,
  idempotencyKey: operation.id + ':accepted',
  metadata: { template: 'offer', message_id: providerMessageId },
})
```

Accepted by provider does not mean delivered. Define delivery events only when a verified webhook establishes delivery. For critical external side effects use domain outbox with a stable operation ID, provider idempotency and reconciliation; persist audit with confirmed outcome, retry recording when needed. Audit append does not make an external side effect atomic. Never retry an email solely because audit append timed out.

For delegated AI/MCP use `actor: {kind:'ai',id:'lia'}` or `actor:{kind:'mcp',id:'lex-mcp'}`, plus `onBehalfOf` verified human ID. For autonomous jobs use `automation` or `service`, without inventing a human actor. On failure/denial use separate registered event with reason code, not the exception payload. Failed database transactions roll back their in-transaction audit; record relevant failures separately from trusted server code after rollback.

## 4. Read (session client)

```ts
import { createAuditReader } from '@doscientos/audit-supabase'
const audit = createAuditReader((name, args) => sessionSupabase.rpc(name, args))
const access = await audit.getAccess(tenantId) // none | own | team
const own = await audit.list({ scope: tenantId, view: 'own', limit: 30 })
if (access === 'team') {
  const filters = { scope: tenantId, view: 'team' as const, personId: selectedUserId, limit: 30 }
  const first = await audit.list(filters)
  const next = first.nextCursor
    ? await audit.list({ ...filters, cursor: first.nextCursor })
    : null
}
// Historial de un registro (si tiene permiso de equipo):
const record = await audit.list({ scope: tenantId, view: 'team', entityType: 'lead', entityId: leadId })
```

`getAccess` permite mostrar u ocultar el selector de equipo, pero no sustituye el control de acceso de cada consulta. Sin autorización, `list` devuelve error de permisos (`AuditPermissionError`), no un histórico vacío engañoso. La vista own no permite filtrar a otra persona. En team, omitir personId muestra todas las acciones que permite la política de dominio, incluyendo jobs no atribuidos. El filtro personId incluye acciones propias y delegadas; actorId identifica el ejecutor directo. Se puede combinar fecha, tipo de entidad, acción, fuente, resultado, requestId y ubicación lógica.

El frontend debe conservar filtros con el cursor, resetearlo al cambiar persona/empresa/fecha/modo y limpiar cache de actividad al perder permisos, cambiar sesión o tenant. Claves de query: identidad, scope, view, filtros y contexto de permiso. Fecha desde inclusiva, hasta exclusiva; se conservan microsegundos. No total count por defecto. No devolver la clave de idempotencia interna. Resolver nombres mediante el directorio de usuarios accesible de la app (no publicar emails ni identidades ajenas mediante un RPC de auditoría). Si el usuario está borrado, mostrar etiqueta neutra e ID si la política lo permite. No guardar nombres de forma indiscriminada en los eventos.

### UI recomendada

- Cuenta > Mi actividad: sin selector de persona, filtros por fechas, acciones y módulo.
- Administración > Actividad: selector de persona desde directorio autorizado, rango de fechas, módulo, acción y origen; vista del equipo solo si access = team.
- Historial de registro: enlazar desde la ficha únicamente si hay permiso de historial correspondiente; no dar historial de terceros a trabajadores mediante esta API. Si el producto necesita un permiso específico de historial compartido, diseñarlo aparte.
- Desktop tabla compacta; móvil lista de actividad y filtros en drawer/chips. Mostrar valores antes/después, o “campo modificado” si solo hay marcador. Separar actor directo y humano delegado, y resultado success/failure/denied. No inferir productividad.
- Estados claros: cargando, sin eventos, acceso denegado, error y reintentar. No consultar por cada pulsación: debounce y paginación con cursor.

## 5. Granularity

Keep events stable and semantic, e.g. `tariff.updated`, represented as entityType tariff + action updated, `lead/email.sent`, `case/document.exported`. Multiple fields in same mutation yield one event. Group multi-record operations by requestId; explicit batch summary metadata counts rather than attaching full CSV. Pick important domain tables only. Do not duplicate existing audit events during migration.

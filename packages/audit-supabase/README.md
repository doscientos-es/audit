# @doscientos/audit-supabase

Adaptador de auditoría sobre PostgreSQL/Supabase. El export raíz es lector; el subpath `/server` es un escritor exclusivo del servidor. No importa ni crea clientes Supabase, ni requiere credenciales en el paquete.

Copiar `sql/001_audit.sql` a una migración versionada de la app (resoluble por el export `@doscientos/audit-supabase/sql/001_audit.sql`). Instalar mediante migraciones revisadas. Definir catálogo, política de acceso y triggers de entidades relevantes. La política inicial deniega toda lectura. Definir access_level (none/own/team) y can_read_event (restricción por evento); la RPC impone el filtro de identidad en own y exige permiso adicional en team. Regenerar tipos Supabase y usar el cliente de sesión del usuario para lecturas.

```ts
import { createAuditReader } from '@doscientos/audit-supabase'
const audit = createAuditReader((name, args) => supabase.rpc(name, args))
const access = await audit.getAccess('company-1')
const own = await audit.list({ scope: 'company-1', view: 'own', limit: 30 })
const team =
  access === 'team'
    ? await audit.list({ scope: 'company-1', view: 'team', personId: selectedUserId })
    : null
```

El escritor se conecta a un cliente service-role dedicado, exclusivamente desde servidor. No exponerlo como RPC genérico ni confiar en actor/scope del navegador. La captura por triggers es atómica; un envío externo necesita idempotencia/outbox gestionado por la app.

Ver [integración y ejemplos](https://github.com/doscientos-es/audit/blob/main/docs/INTEGRATION.md) y [seguridad](https://github.com/doscientos-es/audit/blob/main/docs/SECURITY.md).

## Licencia

[Software propietario](./LICENSE). Solicita autorización previa por escrito para usar el paquete a [dev@doscientos.es](mailto:dev@doscientos.es).

# Doscientos Audit

Un workspace, dos paquetes versionados conjuntamente:

| Paquete                                               | Responsabilidad                                                                                                             |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| [@doscientos/audit-core](packages/audit-core)         | Contrato TypeScript, validación de eventos, diferencias allowlist y puertos de lectura/escritura. Sin dependencias runtime. |
| [@doscientos/audit-supabase](packages/audit-supabase) | Adaptador RPC, migración PostgreSQL, captura transaccional opt-in, consultas paginadas y escritura explícita de servidor.   |

Audit no sustituye Auth, la autorización de negocio, la telemetría ni un sistema de almacenamiento de evidencias. No existe un servidor central de Doscientos: cada aplicación conserva sus datos en su propia base. Las etiquetas, traducciones, presentación y resolución de nombres de usuarios pertenecen al producto o a primitives compartidas de UI.

## Qué registrar

- Precios, tarifas, asignaciones, cambios de estado, permisos, altas/bajas: diferencias de campos aprobados, no snapshots indiscriminados.
- Emails, exportaciones, documentos sensibles, acciones MCP e IA: eventos semánticos explícitos, solo metadatos necesarios.
- Importaciones masivas: resumen por operación con contadores, identificador y resultado, más cambios individuales si son materialmente relevantes para el negocio.
- No registrar navegación, cada clic, escritura de inputs, polling, consultas ordinarias, cuerpo de emails/documentos, secretos, GPS o IP por defecto.

Cada evento tiene scope (tenant o empresa), actor real, entidad afectada, acción, origen, resultado, fecha asignada por el servidor, opcionalmente actor delegado, centro/contexto, correlación, idempotencia, cambios y metadata. Las acciones y campos son definiciones del dominio, no enumeraciones globales.

## Lectura estándar

`getAccess(scope)` devuelve none/own/team para la navegación; `list({scope, view:'own'})` es la vista segura por defecto. `view:'team'` exige el permiso adicional en base de datos. El filtro personId incluye actor humano y delegación verificada, y las restricciones por registro/centro se aplican incluso a un manager. Los productos resuelven nombres y mantienen su UI; no se introduce una tabla de usuarios duplicada.

## Instalación (cuando se publique)

```sh
pnpm add @doscientos/audit-core @doscientos/audit-supabase
```

Para integrar: [guía Supabase y ejemplos](docs/INTEGRATION.md), [seguridad y operación](docs/SECURITY.md), [plan de adopción](docs/ADOPTION.md).

## Desarrollo

Node 22.18 o superior (CI), pnpm 9.15.2:

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm release:check
```

Los tests de persistencia ejecutan la migración en PostgreSQL mediante PGlite (WASM), con roles y JWT simulado. No necesitan un proyecto ni credenciales. Antes de activar en una app, verificar también contra Supabase local real y su modelo de permisos. Véase [publicación](RELEASING.md).

## Ecosistema

- Adoptado: `@doscientos/configs` perfil TypeScript estricto; `@doscientos/changelog` y acción coordinada de [actions](https://github.com/doscientos-es/actions) para releases.
- Auth: la app aporta identidad verificada; core y adaptador no requieren Auth ni React.
- UI, PWA, billing y files: no necesarios en los paquetes. Los consumidores pueden integrarlos.
- Sin variables de entorno propias; el consumidor configura sus clientes Supabase por separado.

## Licencia

[Software propietario](./LICENSE). Que el código sea público no concede permiso
para usarlo. Solicita autorización previa por escrito a [dev@doscientos.es](mailto:dev@doscientos.es).

# Publicación coordinada

Mismo patrón que Files. Ambos paquetes mantienen la misma versión. El core es independiente; el adaptador usa workspace:^ en desarrollo y semver en el tarball.

## Primera publicación

La primera publicación pública usa `0.1.1` porque npm tiene reservada la versión `0.1.0` de ambos paquetes. Con los Trusted Publishers configurados y la CI correcta, ejecutar `release.yml` en `main` con `bootstrap=true` y el SHA aprobado en `expected_sha`. Si solo se publica core, repetir la ejecución con el mismo SHA.

Confirmar ambas versiones en npm y crear la etiqueta anotada `v0.1.1` sobre el commit publicado antes de activar la publicación automática. El adaptador se publica con el tarball de `pnpm pack`, que convierte la dependencia de workspace a semver.

## Trusted Publishing

En npm, configurar los **dos** paquetes con organización GitHub `doscientos-es`, repo `audit`, workflow `release.yml`, entorno `npm-production`, permiso **npm publish**. En GitHub crear environment `npm-production`, restringido a main. La acción compartida está fijada al mismo SHA que Files. Después del bootstrap y comprobación del acceso del bot a main, establecer variable de repo `NPM_WORKSPACE_RELEASE=enabled` (guard explícito del workflow de este repo). No guardar tokens de npm.

Siguientes pushes main: acción prepara bump común si feat/fix/perf o Unreleased, valida workspace, commitea versión/tag y despacha publicación OIDC del commit exacto. Publica core antes de adaptador. Si la mitad falla, reintentar el workflow desde main solo mientras siga en el commit preparado. No mover etiquetas ni rebobinar main para reparar una release. Ver [acción coordinada](https://github.com/doscientos-es/actions#coordinated-workspaces).

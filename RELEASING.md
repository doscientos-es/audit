# Publicación coordinada

Mismo patrón que Files. Ambos paquetes mantienen la misma versión. El core es independiente; el adaptador usa workspace:^ en desarrollo y semver en el tarball.

## Primera publicación

Desde el commit aprobado de main, con `pnpm release:check` correcto:

```sh
mkdir -p ../audit-release
pnpm --dir packages/audit-core pack --pack-destination "$(realpath ../audit-release)"
pnpm --dir packages/audit-supabase pack --pack-destination "$(realpath ../audit-release)"
npm login
npm publish ../audit-release/doscientos-audit-core-0.1.0.tgz --access public
npm view @doscientos/audit-core@0.1.0 version
npm publish ../audit-release/doscientos-audit-supabase-0.1.0.tgz --access public
npm view @doscientos/audit-supabase@0.1.0 version
git tag -a v0.1.0 -m v0.1.0
git push origin v0.1.0
```

No usar `npm publish` en la carpeta del adaptador: pnpm pack resuelve workspace. Requiere permiso de publicación de @doscientos y 2FA en npm. Antes de etiquetar, confirmar ambas versiones en registry. Si solo se publicó core, reintentar el adaptador desde el mismo commit y los mismos artefactos.

## Trusted Publishing

En npm, configurar los **dos** paquetes con organización GitHub `doscientos-es`, repo `audit`, workflow `release.yml`, entorno `npm-production`, permiso **npm publish**. En GitHub crear environment `npm-production`, restringido a main. La acción compartida está fijada al mismo SHA que Files. Después del bootstrap y comprobación del acceso del bot a main, establecer variable de repo `NPM_WORKSPACE_RELEASE=enabled` (guard explícito del workflow de este repo). No guardar tokens de npm.

Siguientes pushes main: acción prepara bump común si feat/fix/perf o Unreleased, valida workspace, commitea versión/tag y despacha publicación OIDC del commit exacto. Publica core antes de adaptador. Si la mitad falla, reintentar el workflow desde main solo mientras siga en el commit preparado. No mover etiquetas ni rebobinar main para reparar una release. Ver [acción coordinada](https://github.com/doscientos-es/actions#coordinated-workspaces).

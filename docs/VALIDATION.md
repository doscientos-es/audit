# Validación 0.1.0 — hardened pre-release

- TypeScript estricto y build ESM/CommonJS con declaraciones.
- 40 pruebas superadas (24 core, 4 RPC, 12 PostgreSQL).
- Pruebas independientes de PostgreSQL PGlite: acceso por defecto denegado, empleado/manager, consulta de acciones delegadas, revocación y degradación de permisos, aislamiento entre empresas, restricciones por entidad, manipulación denegada, rollback, valores decimales exactos, marcadores privados, idempotencia y cursores con fechas idénticas.
- Dataset sintético de 12.000 eventos: consulta de actividad personal con 30 coincidencias, paginación sin duplicados y EXPLAIN usando índice de persona.
- Prueba de tipos adicional con Supabase JS instalado en Sardà, usando un contrato de tipos sintético equivalente al de las RPC. No es una generación real de tipos de Supabase.
- Release check: tarballs con contenido allowlist, dependencia workspace resuelta, mismo versionado, imports ESM/CJS y export SQL comprobados en consumidor aislado.

La migración 001 y API se han endurecido antes de la primera publicación; no se ha aplicado a ningún proyecto de cliente. No se ha publicado npm. Antes de integrar comprobar PostgREST real con tipos generados, permisos reales de la app, concorrencia multi-conexión, rendimiento realista y conciliación con historial previo. PGlite no sustituye esa validación de integración.

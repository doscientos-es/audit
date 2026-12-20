# Adopción por aplicación

Este repositorio solo prepara los paquetes; no instala ni migra ninguna base de cliente. Plan siguiente:

| App | Primera cobertura de valor | Permisos y conciliación |
| --- | --- | --- |
| SACMA | Cambios de tarifas, servicios, estados, asignaciones y workflow de equipo | Mantener restricciones laborales y permisos de actividad actuales; no copiar payloads históricos ni duplicar triggers. |
| Backoffice | Leads, responsable, fase, ofertas, envío de correo, exportaciones | Adaptar audit_events histórico con un lector legacy de detalle; migrar campos allowlist, mantener correlación. |
| Sardà | Expediciones, rutas, asignaciones flota, tarifas e incidencias | Unificar la actividad del equipo sin perder accesos de owner/admin y eventos históricos. |
| Menos Líos | Presupuestos, trabajos, facturación, permisos, acciones de Lía | Scope tenant estricto; superadmin de plataforma separado, sin acceso global implícito. |
| LEX | Expedientes, permisos, metadatos de documentos, accesos/exportaciones sensibles, MCP | Comprobar permiso actual por expediente y tipo de evento; nunca guardar contenido del expediente o documento. |

## Criterios para el piloto SACMA

1. Revisar tablas, funciones, políticas y acciones legacy en main y probar con fixtures sintéticas. Acordar catálogo de eventos y campos, política de acceso, retención y condiciones de captura.
2. Instalar migración package en test, configurar adaptadores al dominio y pruebas RLS. Mantener el histórico original, con adaptación explícita de lectura y fecha/ID originales; no inventar campos inexistentes. Cambiar triggers por fases en una transacción para evitar solapamientos.
3. Integrar historial por entidad, por usuario y auditoría global con las primitives de @doscientos/ui. Usar filtros por actor, origen, fecha, acción y objeto según permisos. El usuario ve diferencias antes/después, no IDs técnicos sin contexto. No convertir todos los listados en audit logs.
4. Validar flujo normal, accesos denegados, no-op, borrados, concurrencia, rendimiento y rollback. Comparar eventos producidos con expected fixture. Validar en test y solicitar aprobación antes de activar en producción.
5. Con un segundo consumidor real, extraer únicamente primitives UI que se repitan. No añadir un audit-react prematuramente.

## Contrato de lectura común

Para cada consumidor probar una matriz de empleado activo, manager activo, manager limitado a centro/caso, miembro de otra empresa, miembro desactivado y cambio de rol durante la paginación. Cada consulta debe pasar por getAccess/list del cliente autenticado, nunca por service_role. El manager limitado exige un can_read_event específico para su ámbito. Los eventos legacy deben respetar la misma autorización; no unir una tabla legacy sin filtros adecuados.

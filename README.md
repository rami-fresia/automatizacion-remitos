# Generación automática de remitos en Zoho Books

Automatización en producción desde marzo de 2026 para una agencia de marketing de Córdoba, Argentina. Cada mes genera y envía los remitos de todos los clientes activos en Zoho Books a partir de una planilla de Google Sheets, sin que nadie toque nada.

| Métrica | Valor |
|---------|-------|
| Remitos por mes | ~29 |
| Remitos generados desde que está en producción | más de 200 |
| Tiempo por corrida | ~8 minutos (incluye espera entre clientes) |
| Trabajo manual que reemplaza | ~2,5 h por mes de carga en Zoho |
| Remitos duplicados | 0 |

**Contenido del repo**

```
workflow/creacion-de-remitos.json   → workflow exportado de n8n (importable, sin datos reales)
src/                                → código de los nodos Code, comentado
tests/                              → 12 tests de la lógica de fechas, filtros y candado
assets/                             → captura del workflow
```

---

## El problema

La agencia factura un abono mensual fijo a cada cliente. Todos los meses la administrativa tenía que entrar a Zoho Books, elegir el cliente, cargar monto, descripción y fechas de vencimiento, guardar y marcar como enviado. Una vez por cliente, unas 29 veces por mes.

Era un trabajo repetitivo, con riesgo de errores de tipeo, de olvidarse un cliente o de facturar dos veces el mismo período.

## La solución

Un workflow de n8n de 14 nodos que corre solo **el día 25 de cada mes a las 08:00** (`0 8 25 * *`):

```mermaid
flowchart TD
    A["⏰ Cron<br/>día 25 · 08:00"] --> B["Sheets<br/>leer hoja Clientes"]
    B --> C["Code<br/>filtrar, validar y calcular fechas"]
    C --> D{"¿Datos OK?"}
    D -->|no| E1["Sheets<br/>hoja Errores"]
    D -->|sí| L["Bucle<br/>un cliente por vez"]
    L --> Z["HTTP · Zoho Books<br/>POST /estimates<br/>(4 intentos)"]
    Z --> V["Code<br/>extraer ID y validar"]
    V --> F{"¿Zoho lo creó?"}
    F -->|sí| S["HTTP · Zoho<br/>marcar como enviado"]
    S --> LOG["Sheets<br/>Log_Creacion"]
    LOG --> K["Sheets<br/>escribir periodo_facturado<br/>🔒 candado"]
    F -->|no| E2["Sheets<br/>hoja Errores_API"]
    K --> W["Esperar 10 s"]
    E2 --> W
    W --> L
```

![Workflow en n8n](assets/workflow-remitos-n8n.png)

*La captura muestra el nombre original del disparador ("Día 1"); hoy corre el día 25 (ver [Decisiones técnicas](#decisiones-técnicas)).*

## Recorrido nodo por nodo

| # | Nodo | Tipo | Qué hace |
|---|------|------|----------|
| 1 | Día 25 - 08:00 AM | Schedule Trigger | Dispara el workflow con la expresión cron `0 8 25 * *` |
| 2 | Sheets - Leer Clientes | Google Sheets | Lee todas las filas de la hoja `Clientes` |
| 3 | Filtrar y Calcular Fechas | Code (JS) | Descarta inactivos, vacíos y ya facturados; valida datos; calcula período y vencimiento; arma el body para Zoho → [código](src/filtrar-y-calcular-fechas.js) |
| 4 | If | If | Separa los clientes válidos de las filas con datos incompletos |
| 5 | Sheets - Errores de Datos | Google Sheets | Registra en `Errores` las filas que no se pueden facturar y por qué |
| 6 | Bucle por Cliente | Split in Batches | Procesa un cliente por vez para respetar los límites de la API |
| 7 | Zoho - Crear Estimación | HTTP Request | `POST /books/v3/estimates` con OAuth2. Reintenta hasta 4 veces cada 5 s; si igual falla, sigue con el próximo cliente (`continueRegularOutput`) |
| 8 | Extraer ID y Validar | Code (JS) | Confirma que la respuesta tenga `estimate_id` y arma el resultado de éxito o de error → [código](src/extraer-id-y-validar.js) |
| 9 | Evaluar Estado | If | Separa éxitos de errores de la API |
| 10 | Zoho - Marcar Enviado | HTTP Request | `POST /estimates/{id}/status/sent` |
| 11 | Sheets - Log | Google Sheets | Registra en `Log_Creacion` el número de remito, monto y vencimiento |
| 12 | Sheets - Marcar Facturado | Google Sheets | Escribe el período en `periodo_facturado` (el candado). Reintenta 2 veces |
| 13 | Sheets - Log Errores API | Google Sheets | Registra en `Errores_API` el mensaje que devolvió Zoho |
| 14 | Wait | Wait | 10 s entre clientes, y vuelve al bucle |

Además, el workflow tiene asignado un **Error Workflow** que avisa por mail si algo falla fuera de lo previsto (por ejemplo, que no se pueda leer la planilla).

## Decisiones técnicas

**Candado anti-duplicado.** Al terminar cada cliente, el workflow escribe el período facturado (por ejemplo `Noviembre de 2026`) en la planilla. Antes de crear un remito compara contra ese campo y, si ya está, lo saltea. Se puede volver a ejecutar el workflow sin riesgo de facturar dos veces.

**Cobro a mes vencido.** El remito factura el mes trabajado, no el que empieza. El cálculo se hace con Luxon: `mesFacturar = today.minus({ months: 1 })`.

**Generación adelantada al día 25.** Originalmente corría el día 1. Se adelantó para que el sistema de cobranza ([automatizacion-cobranzas-whatsapp](https://github.com/rami-fresia/automatizacion-cobranzas-whatsapp)) pudiera mandar un primer aviso 12 días antes del vencimiento: con vencimientos el día 10, ese aviso cae antes de fin de mes, cuando el remito todavía no existía. Para no romper la lógica, el código toma como referencia el día 1 del mes siguiente (`now.plus({ months: 1 }).startOf('month')`), así las fechas, la descripción y los vencimientos quedan iguales que antes. La transición se verificó contra Zoho: cero períodos salteados y cero duplicados.

**Un error no corta la corrida.** El nodo de Zoho tiene reintentos y `onError: continueRegularOutput`: si un cliente falla, se registra y se sigue con el siguiente. Los errores se separan en dos hojas según su origen: datos incompletos en la planilla (`Errores`) o rechazo de la API (`Errores_API`). Así se sabe enseguida si hay que corregir la planilla o mirar Zoho.

**Validar la respuesta, no asumirla.** Que el HTTP Request no tire error no quiere decir que el remito se haya creado. El nodo *Extraer ID y Validar* comprueba que la respuesta traiga `estimate.estimate_id`; si no, lo trata como error con el mensaje de Zoho.

**Rate limiting.** 10 segundos entre clientes para no chocar con los límites de la API de Zoho.

**Vencimientos flexibles.** La columna `fecha_vencimiento` acepta un día del mes (`10`), una fecha fija (`15/05/2026`) o vacío (usa la fecha del remito). Si el día no existe en ese mes (por ejemplo, 31 en noviembre), se ajusta al último día.

## Planilla de origen

Hoja **Clientes**:

| Campo | Descripción |
|-------|-------------|
| `contact_id` | ID del cliente en Zoho Books |
| `cliente_nombre` | Nombre del cliente |
| `monto` | Abono mensual |
| `fecha_vencimiento` | Día del mes, fecha fija o vacío |
| `activo` | `TRUE` para incluirlo en el ciclo |
| `Whatsapp` | Número de contacto; se guarda en un campo personalizado del remito y lo usa la [cobranza automática](https://github.com/rami-fresia/automatizacion-cobranzas-whatsapp) |
| `periodo_facturado` | Último período facturado (el candado) |

Hojas de log: **Log_Creacion** (cada remito creado), **Errores** (datos inválidos) y **Errores_API** (respuestas fallidas de Zoho).

## Tests

La lógica de negocio vive en el nodo *Filtrar y Calcular Fechas*. Los tests ejecutan **el mismo código del nodo** simulando el entorno de n8n (`$input` y `DateTime` de Luxon con una fecha fija):

```bash
npm install
npm test
```

```
ok 1 - factura a mes vencido: la corrida del 25/11 factura noviembre con fecha 01/12
ok 2 - el cambio de año se calcula bien (corrida del 25/12 factura diciembre)
ok 3 - candado anti-duplicado: si el período ya está facturado, se saltea
ok 4 - un período anterior en el candado no bloquea la facturación
ok 5 - clientes inactivos se ignoran
ok 6 - filas separadoras vacías se ignoran sin generar error
ok 7 - fila incompleta genera ERROR_DATOS indicando qué falta
ok 8 - vencimiento como día del mes
ok 9 - día 31 en un mes de 30 días se ajusta al último día
ok 10 - vencimiento como fecha fija dd/mm/aaaa
ok 11 - sin vencimiento usa la fecha del remito
ok 12 - monto numérico se envía como número
# pass 12 · fail 0 · todo 1
```

## Cómo importarlo

1. En n8n: **Workflows → Import from File** → `workflow/creacion-de-remitos.json`.
2. Crear las credenciales: **Google Service Account** (con acceso a la planilla) y **Zoho Books OAuth2**.
3. Reemplazar los marcadores:
   - `<GOOGLE_SHEET_ID>` en los nodos de Sheets.
   - `<ZOHO_ORG_ID>` en las URLs de los nodos HTTP.
   - `<ZOHO_CUSTOMFIELD_ID_WHATSAPP>` en el nodo *Filtrar y Calcular Fechas*.
4. Crear la planilla con las hojas y columnas de arriba.

## Limitaciones conocidas y próximas mejoras

- **Candado después de crear el remito.** Si Zoho crea el remito pero falla la escritura del candado en la planilla (aun después de los reintentos), una nueva ejecución podría duplicarlo. Mejora: antes de crear, consultar en Zoho si ya existe un remito de ese cliente y período (idempotencia del lado de Zoho).
- **Formato del monto.** El monto se limpia dejando solo dígitos y puntos. Funciona con números sin formato (`150000`), pero un monto escrito con formato argentino (`1.500.000` o `$ 80.000,50`) se interpretaría mal. Mejora: normalizar el separador de miles y el decimal, y rechazar como `ERROR_DATOS` cualquier monto que no dé un número mayor a cero (está como `test.todo`).
- **Comparación del período como texto.** El candado compara el texto exacto (`Noviembre de 2026`). Mejora: guardar y comparar mes y año normalizados (`2026-11`).
- **Resumen de la corrida.** Hoy los resultados quedan en las hojas de log. Mejora: un mail de resumen al terminar (creados / errores).

## Stack

- **n8n** self-hosted (Docker + EasyPanel en un [VPS](https://github.com/rami-fresia/production-vps-infrastructure)) como orquestador
- **Zoho Books API v3** con OAuth 2.0
- **Google Sheets API** con Service Account como fuente de datos y log
- **JavaScript** (nodos Code con Luxon) para filtros y cálculo de fechas
- **Node.js test runner** (`node:test`) para los tests

## Seguridad

El workflow exportado no contiene credenciales: n8n exporta solo referencias, y esas referencias también se reemplazaron por marcadores, igual que los IDs de la planilla y de la organización de Zoho. El repo no tiene datos de clientes. En producción, las credenciales viven cifradas en el gestor de credenciales de n8n.

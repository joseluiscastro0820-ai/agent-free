# Bandeja de webhooks de WhatsApp (`webhook_events_inbox`)

Migración `066_webhook_events_inbox.sql` + `src/lib/whatsapp/webhook-inbox.ts`
(registro) + `src/lib/whatsapp/webhook-reprocess.ts` y
`GET /api/whatsapp/webhook/reprocess` (reproceso automático, Fase 2).

## Para qué sirve

`POST /api/whatsapp/webhook` responde 200 a Meta y procesa dentro de `after()`.
Meta **no reintenta** una vez que recibió el 200, así que si el procesamiento
lanzaba una excepción el mensaje se perdía y solo quedaba un `console.error`.

Ahora, dentro de `after()` y antes de procesar, la ruta guarda el JSON crudo del
POST (sin cabeceras, firma ni tokens) en `webhook_events_inbox` y al terminar lo
marca:

| `status`  | Significa                                                                 |
|-----------|---------------------------------------------------------------------------|
| `pending` | Se está procesando, o el proceso murió antes de terminar (timeout/crash). |
| `done`    | `processWebhook` terminó sin lanzar excepción (o se reprocesó bien).      |
| `failed`  | Lanzó excepción; el texto queda en `last_error`.                          |

Garantías y límites (honestos):

- Si la inserción falla (p. ej. migración 066 sin aplicar) el webhook se procesa
  igual que antes; solo se registra un `console.warn`.
- `done` significa "no se propagó ninguna excepción". Algunos handlers internos
  capturan sus propios errores y solo los registran en logs; esos casos no
  quedan como `failed` y por tanto no se reprocesan.
- Un `pending` con más de ~5 minutos de antigüedad es un evento cuyo
  procesamiento fue cortado (la ruta tiene `maxDuration = 60 s`): se trata como
  `failed`.
- La tabla guarda teléfonos, nombres y mensajes de clientes: solo `service_role`
  puede leerla (RLS sin políticas + REVOKE a anon/authenticated).

## Reproceso automático

El código de procesamiento vive ahora en `src/lib/whatsapp/process-webhook.ts`
(extraído tal cual de `route.ts`, que solo puede exportar handlers HTTP). La ruta
en vivo y el reproceso llaman a la **misma** función `processWebhook`; el
reproceso la llama con `{ replay: true }`.

### Ruta

`GET` (o `POST`) `/api/whatsapp/webhook/reprocess`

- Auth: igual que `/api/automations/cron` y `/api/flows/cron`: cabecera
  `x-cron-secret` = `AUTOMATION_CRON_SECRET`. Además acepta
  `Authorization: Bearer <secreto>` (lo que envía Vercel Cron) con
  `AUTOMATION_CRON_SECRET` o, si se define, `CRON_SECRET`. Sin ningún secreto
  configurado responde 503; con secreto incorrecto, 401. El secreto nunca se
  imprime ni se registra.
- La ruta queda bajo `/api/whatsapp/webhook/…` a propósito: el middleware deja
  pasar sin sesión todo lo que contenga `/webhook` y aquí el control es el
  secreto.
- Qué hace por corrida: toma hasta **10** filas con `status` `failed` o `pending`,
  `received_at` de hace más de **5 min** y `attempts < 5`, de la más vieja a la
  más nueva. Por cada una: *reclama* la fila (`UPDATE attempts = attempts + 1
  WHERE id = … AND attempts = <valor leído>`; si otra corrida ya la reclamó,
  la salta), reprocesa el payload, y la marca `done` o `failed` + `last_error`.
  Deja de arrancar filas nuevas pasados ~45 s (el límite de la función es 60 s).
- Respuesta: `{ picked, done, failed, skipped, exhausted }`. `exhausted` =
  filas sin resolver que ya agotaron los 5 intentos (hay que mirarlas a mano;
  nunca se vuelven a tomar solas). Si la consulta falla (p. ej. tabla
  inexistente) responde 500 con `error`.
- Cuando una fila reprocesada termina bien y tenía un `last_error`, queda en
  `done` con el texto `[reprocesado ok, intento N] <error anterior>` para
  auditoría.

### Cómo programarlo (no hay cron registrado en `vercel.json`)

`vercel.json` solo define `regions`; **ningún** cron del repo está registrado
ahí. Los existentes (`/api/automations/cron`, `/api/flows/cron`) se invocan con
un pinger externo (ver `docs/docker.md`). Por coherencia, esta ruta también
queda **sin registrar en `vercel.json`**. Opciones:

1. Pinger externo cada 5-10 min con `x-cron-secret` (lo recomendado, es lo que
   ya se hace con los otros dos).
2. Vercel Cron: en el plan **Hobby** solo se permiten crons una vez al día, lo
   que dejaría un mensaje fallido hasta 24 h sin reprocesar; en Pro se puede cada
   5 min (`"crons": [{ "path": "/api/whatsapp/webhook/reprocess", "schedule":
   "*/5 * * * *" }]`) y hay que definir `CRON_SECRET` en Vercel (Vercel lo envía
   como `Authorization: Bearer`). No se registró para no desplegar un cron que
   Hobby rechaza o que corre una vez al día sin que Jose lo haya decidido.

### Qué garantiza (idempotencia) y qué no

Reprocesar un payload es seguro porque cada efecto tiene su barrera:

| Evento del payload | Barrera contra duplicar |
|---|---|
| Mensaje entrante | `upsert` con `onConflict: conversation_id,message_id` (índice único, migración 037) + `ignoreDuplicates`. Si el mensaje ya estaba guardado la función **retorna antes** del bump de no leídos, flows, automatizaciones, respuesta de IA, webhooks salientes y devoluciones. Un mensaje que nunca llegó a guardarse se procesa una sola vez, completo. |
| Contacto / conversación | Buscar-o-crear con manejo de violación de unicidad (migraciones 022 y 036). |
| Reacciones | `upsert`/`delete` por (mensaje, actor): repetir da el mismo estado. |
| Llamadas | Cada `call_id` se reclama en `conversation_events` (índice único); la segunda vez no reenvía el aviso. (Sí repite el `reject` a Meta, inocuo.) |
| Estados de entrega (sent/delivered/read/failed) | Escritura **solo hacia adelante** (`sending < sent < delivered < read`; `failed` solo desde `sending/sent/failed`), así un estado viejo no retrocede un mensaje. En modo replay **no** se reenvía el webhook saliente `message.status_updated`. |
| Medios | La ruta del objeto en Storage es determinista (`upsert: true`), repetir no crea copias. |
| Plantillas (`message_template_*`) | Se aplican otra vez; **riesgo aceptado**: si entre el fallo y el reproceso Meta mandó un estado más nuevo de la misma plantilla, el reproceso lo pisa hasta el siguiente "Sincronizar con Meta". |

Límites que hay que conocer:

- **Efectos de un mensaje ya guardado no se re-ejecutan.** Si la corrida original
  guardó el mensaje y murió *después* (antes de la IA, los flows o las
  automatizaciones), el reproceso lo ve como duplicado y no hace nada: no hay
  duplicados, pero tampoco se recupera esa respuesta automática. Es la decisión
  segura (preferimos perder una auto-respuesta a mandar dos al cliente). Esa
  conversación hay que revisarla a mano.
- `done` tras un reproceso solo significa que no hubo excepción.
- La corrida original y el reproceso no se bloquean entre sí; por eso el
  reproceso solo toma filas de más de 5 min y la deduplicación de mensajes es la
  que protege de verdad.

## Ver qué hay que revisar

```sql
select id, received_at, status, attempts, left(last_error, 200) as error
from webhook_events_inbox
where status = 'failed'
   or (status = 'pending' and received_at < now() - interval '5 minutes')
order by received_at;

-- sin resolver y fuera de intentos (necesitan una persona):
select id, received_at, attempts, left(last_error, 200) as error
from webhook_events_inbox
where status <> 'done' and attempts >= 5;
```

## Reprocesar a mano (si el automático está apagado o una fila agotó intentos)

La forma más segura es reenviar el payload guardado al propio webhook, firmado con
el `META_APP_SECRET` (la ruta verifica la firma HMAC igual que con Meta). Hazlo
desde tu máquina, nunca pegues el secreto en el repo ni en logs.

1. Copia el `payload` de la fila (columna JSON) a un archivo `payload.json`.
2. Ejecuta (Node 20+, con `META_APP_SECRET` y `WEBHOOK_URL` en el entorno):

```js
// node replay.js payload.json
import { readFileSync } from 'node:fs'
import crypto from 'node:crypto'

const raw = readFileSync(process.argv[2], 'utf8').trim()
const sig = 'sha256=' + crypto.createHmac('sha256', process.env.META_APP_SECRET).update(raw).digest('hex')
const res = await fetch(process.env.WEBHOOK_URL, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig },
  body: raw,
})
console.log(res.status, await res.text())
```

3. Reprocesar así crea una fila NUEVA en la bandeja (es un POST más) y usa el
   camino en vivo (no el modo replay). Marca la original para que no se repita:

```sql
update webhook_events_inbox set attempts = attempts + 1, status = 'done',
  last_error = coalesce(last_error, '') || ' [reprocesado a mano]'
where id = '<id de la fila original>';
```

## Reintentos al enviar a Meta (`src/lib/whatsapp/meta-api.ts`)

Los envíos de mensajes (texto, media, plantilla, interactivos, reacción) reintentan
**solo** cuando Meta respondió explícitamente `429` o `5xx`: hasta 2 reintentos
(3 intentos), espera exponencial con jitter (≈0,5 s → 1 s → tope 4 s) o el
`Retry-After` de Meta si viene (si pide más de 8 s no se espera: se devuelve el
error). **Nunca** se reintenta: un fallo de red/timeout (el POST pudo haber sido
aceptado), ni ningún 4xx (validación, token, ventana de 24 h). Riesgo residual,
sin solución del lado nuestro porque la API de mensajes de Meta no tiene clave de
idempotencia: un `5xx` que Meta emita *después* de aceptar el mensaje duplicaría
el envío en el reintento.

## Retención

No se purga sola. Limpia periódicamente lo ya resuelto:

```sql
delete from webhook_events_inbox where status = 'done' and received_at < now() - interval '14 days';
```

## Orden de despliegue

1. `066_webhook_events_inbox.sql` (ya aplicada) **antes** del código que escribe en la tabla.
2. `069_message_delivery_errors.sql` **antes** del código de Fase 2 (si el código sale
   primero no se rompe nada: el webhook detecta la columna inexistente y guarda el
   estado sin el motivo; solo se pierde el motivo de los fallos de ese intervalo).
3. Definir `AUTOMATION_CRON_SECRET` en Vercel (si aún no existe) y programar el pinger
   de `/api/whatsapp/webhook/reprocess`.

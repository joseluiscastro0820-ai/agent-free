# Bandeja de webhooks de WhatsApp (`webhook_events_inbox`)

Migración `066_webhook_events_inbox.sql` + `src/lib/whatsapp/webhook-inbox.ts`.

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
| `done`    | `processWebhook` terminó sin lanzar excepción.                            |
| `failed`  | Lanzó excepción; el texto queda en `last_error`.                          |

Garantías y límites (honestos):

- Si la inserción falla (p. ej. migración 066 sin aplicar) el webhook se procesa
  igual que antes; solo se registra un `console.warn`.
- `done` significa "no se propagó ninguna excepción". Algunos handlers internos
  capturan sus propios errores y solo los registran en logs; esos casos no
  quedan como `failed`.
- Un `pending` con más de ~2 minutos de antigüedad es un evento cuyo
  procesamiento fue cortado: trátalo como `failed`.
- **No hay reproceso automático todavía.** Reprocesar es manual (abajo).
- La tabla guarda teléfonos, nombres y mensajes de clientes: solo `service_role`
  puede leerla (RLS sin políticas + REVOKE a anon/authenticated).

## Ver qué hay que revisar

```sql
select id, received_at, status, attempts, left(last_error, 200) as error
from webhook_events_inbox
where status = 'failed'
   or (status = 'pending' and received_at < now() - interval '2 minutes')
order by received_at;
```

## Reprocesar a mano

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

3. Reprocesar crea una fila NUEVA en la bandeja (es un POST más). Marca la
   original para que no se repita:

```sql
update webhook_events_inbox set attempts = attempts + 1, status = 'done',
  last_error = coalesce(last_error, '') || ' [reprocesado a mano]'
where id = '<id de la fila original>';
```

Antes de reprocesar un evento que falló a medias, revisa si parte de él ya se
aplicó (mensaje ya en `messages`, estado ya actualizado): reenviarlo completo
puede duplicar efectos secundarios (respuestas de IA, automatizaciones). Los
eventos de mensaje entrante se deduplican por el `wamid` de WhatsApp en la
tabla `messages`; los de IA/automatizaciones no necesariamente.

## Retención

No se purga sola. Limpia periódicamente lo ya resuelto:

```sql
delete from webhook_events_inbox where status = 'done' and received_at < now() - interval '14 days';
```

## Orden de despliegue

Aplicar `066_webhook_events_inbox.sql` **antes** de desplegar el código que
escribe en la tabla.

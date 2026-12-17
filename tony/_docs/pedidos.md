# Tony Aguirre · Pedidos: enlace del comprador, correo de pago y envío

Estado al 17 dic 2026. Este documento no contiene claves.

## 1. Lo que ve el comprador

- **Correo de pago** (Resend, `correoPedidoPagado`):
  - Sale solo cuando Stripe confirmó el pago y cuadraron sesión, `livemode`, importe y moneda: lo envía el webhook o, si Resend falla, el cron.
  - Sale una sola vez: reclamo atómico en `pedidos.correo_estado` y `Idempotency-Key: pedidos-<id>`.
  - Incluye el botón **«Ver estado de mi pedido»** y la misma URL en texto: `https://tonyaguirre.com.mx/mi-pedido#f=FOLIO&t=TOKEN`.
  - Desglose: producto, talla, cantidad × precio, importe por línea, subtotal, envío, total, folio, fecha de pago y dirección de envío completa.
  - No promete avisos de envío. Dice que el enlace mostrará la preparación y la guía cuando se registren.
- **Página `/mi-pedido`**:
  - Funciona en cualquier dispositivo, sin cookie y con la tienda cerrada.
  - Folio y token viajan en el **fragmento** (`#…`), que el navegador no manda al servidor ni en el Referer. La página los envía por `POST /api/pedido/estado` y deja en la barra solo `?f=FOLIO`, que sin el token no abre nada.
  - El token se guarda solo en `sessionStorage` de esa pestaña.
  - Encabezados: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex` y CSP con `connect-src 'self'`.
  - Muestra el estado del pago y, si está pagado, la preparación y el envío **solo con las etapas registradas y su fecha real**, además de paquetería, guía y enlace de rastreo https.
  - No muestra calle, colonia, CP, teléfono ni correo completo (el correo aparece enmascarado).
  - Sin datos válidos regresa a la landing. No muestra la tienda.
- **`/pedido`**:
  - Sin autorización hace 302 a la landing, como antes.
  - Un enlace antiguo con `?f=&t=` válidos hace 303 a `/mi-pedido#…`.
  - Ya no existe `GET /api/tienda/pedido?f=&t=`.

## 2. El token del pedido

- `token = base64url(HMAC-SHA256(PEDIDOS_CLAVE, "pedido-estado:v1:" + id)).slice(0, 32)`. El id del pedido es un UUID aleatorio.
- La base guarda solo `sha256(token)` (`token_hash`), nunca el token en claro.
  - Así el cron puede rehacer el mismo enlace en cada reintento sin tenerlo guardado.
- Al validar se acepta el HMAC recalculado o el hash guardado. Si `PEDIDOS_CLAVE` rota, los enlaces ya enviados siguen abriendo.
- Token incorrecto, de otro pedido o folio inexistente: mismo 404 y el mismo texto. Límite de 120 consultas por IP cada 10 min.
- Logs: correos y cadenas largas tipo token se ocultan (`redactar`) en errores de Stripe y de Resend.

## 3. Actualizar el envío (administración)

Autorización: `Authorization: Bearer $ADMIN_KEY`. No envía correos: el comprador ve el cambio en su enlace.

```bash
# Solo pagos reales por entregar, sin datos personales. Para revisar las simulaciones,
# usar /api/admin/envio?modo=prueba con la misma autenticación.
curl -s https://tonyaguirre.com.mx/api/admin/envio -H "Authorization: Bearer $ADMIN_KEY"
# Detalle para surtir (dirección, teléfono, piezas e historial)
curl -s "https://tonyaguirre.com.mx/api/admin/envio?folio=TA-XXXXXX" -H "Authorization: Bearer $ADMIN_KEY"
# En preparación
curl -s -X POST https://tonyaguirre.com.mx/api/admin/envio -H "Authorization: Bearer $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"folio":"TA-XXXXXX","estado":"preparando"}'
# Enviado (paquetería obligatoria; guía y URL https opcionales)
curl -s -X POST https://tonyaguirre.com.mx/api/admin/envio -H "Authorization: Bearer $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"folio":"TA-XXXXXX","estado":"enviado","paqueteria":"DHL Express","guia":"1234567890","rastreo_url":"https://…"}'
```

- Etapas: `pendiente` → `preparando` → `enviado` → `entregado`. Solo avanzan.
  - Para corregir un error manda `"corregir": true`. Se borran las fechas de las etapas posteriores.
- Solo pedidos `pagado` sin revisión pendiente: un pedido en revisión, pendiente o vencido da 409.
- Cada cambio queda en `pedido_envio_historial` (con `nota` opcional).

## 4. ¿Lista para vender?

`GET /api/admin/tienda` (ADMIN_KEY) lista lo que falta, sin mostrar valores secretos: clave live + `PAGOS_REALES`, webhook, `PEDIDOS_CLAVE`, correo sin `CORREO_SOLO_A`, cobertura (`paises_envio`), existencias confirmadas y la migración de envío. **No abre la tienda.**

- **Compra pública** (`MERCH_ESTADO=abierta` o drop vencido sin `cerrada`, y sin vista previa). Exige todo esto:
  - Stripe live con `PAGOS_REALES=1`.
  - `STRIPE_WEBHOOK_SECRET`.
  - `PEDIDOS_CLAVE`.
  - Correo activo (`CORREO_ACTIVO`, `CORREO_REMITENTE`, `RESEND_API_KEY`) y `CORREO_SOLO_A` vacío.
  - Si falta algo: 503 `tienda_no_lista`, **sin crear pedido ni apartar piezas**.
- Además, en modo real: cobertura definida y stock confirmado por variante. Sin cobertura da 503; sin stock, 409.
- **Vista previa privada** (`/merch?acceso=…`): en modo prueba solo exige `PEDIDOS_CLAVE`. Sin clave de Stripe registra el pedido sin cobro.

## 5. Migración (aditiva)

`db/migracion-2026-12-17-envio.sql`: columnas `envio_*` en `pedidos` (con `envio_estado` default `pendiente`) y la tabla `pedido_envio_historial`. No borra ni cambia datos. Está también al final de `db/esquema.sql`. Aplicarla **antes** de desplegar este código.

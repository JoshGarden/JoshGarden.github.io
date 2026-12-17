# Tony Aguirre · Conectar Stripe (último paso)

Estado al 8 dic 2026 (commit en master): el código de pagos está terminado y probado con un Stripe simulado.
En producción **no hay ninguna variable de Stripe**, así que la tienda (cerrada al público) no puede cobrar.
Este documento no contiene claves; los valores reales se capturan solo en Vercel.

## 1. Qué hace el código hoy

- **Checkout** (`api/_lib/stripe.js`, REST sin SDK):
  - Crea una sesión `mode=payment` con `locale=es` y solo tarjeta (`payment_method_types[]=card`).
  - Línea por producto+talla: nombre «Producto · Talla X», `unit_amount` y `currency` del servidor, y `metadata.variante_id`/`talla`.
  - Envío fijo por pedido como `shipping_options[0]` (importe de `ajustes.tienda.envio_centavos`).
  - `client_reference_id` y `metadata.pedido_id` = id del pedido; `metadata.lineas` = `variante:cantidad,…`.
  - `Idempotency-Key: checkout-<pedido>`.
  - `expires_at` = reserva de 31 min (Stripe exige ≥ 30).
  - Regreso: `/mi-pedido?f=FOLIO&regreso=1` (éxito) y `&cancelado=1` (cancelación). **Solo el folio**: el token del pedido nunca se manda a Stripe. La página de regreso **solo consulta**; nunca da por pagado (ver `_docs/pedidos.md`).
- **Webhook** `POST /api/pagos/stripe`: única vía para marcar pagado.
  - Verifica `Stripe-Signature` (HMAC-SHA256 de `t.cuerpo`, tolerancia 5 min).
  - Idempotente por `event.id` (tabla `eventos_pasarela`, en la misma transacción que el cambio de estado).
  - Para **confirmar** un pago exige todo esto:
    - `payment_status = "paid"`.
    - Sesión = `pedidos.pasarela_sesion`.
    - `livemode` del evento y de la sesión = modo del pedido.
    - `amount_total` entero igual al total (subtotal + envío).
    - `currency` presente e igual a la del pedido.
  - Si algo falta o no cuadra, el pedido queda **«en revisión»**: sin confirmación, sin correo ni surtido, y el evento guardado.
  - Vencida/fallida: libera solo si la sesión y el `livemode` son los del pedido (no requiere importe).
- **Cron** (cada 15 min): no libera por reloj una sesión de Stripe. Consulta `GET /v1/checkout/sessions/:id` y:
  - Solo devuelve piezas si la sesión es la del pedido, su `livemode` coincide y está `expired` sin pago.
  - Si Stripe dice pagada pero no llegó el webhook, la marca para conciliar.
- **Modos**:
  - Con `sk_test_…` el pedido es «prueba» y nunca toca inventario real.
  - Con `sk_live_…` / `rk_live_…` el pedido es «real», pero solo si además `PAGOS_REALES=1`. Sin eso, la clave live se bloquea.

## 2. Webhook a registrar en Stripe (Developers → Webhooks → Add endpoint)

- URL exacta: `https://tonyaguirre.com.mx/api/pagos/stripe`
- Eventos (solo estos cuatro):
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
- Registrar un endpoint en **modo prueba** y, cuando se abra la venta, otro en **modo live**. Cada uno tiene su propio signing secret `whsec_…`.
- Usa la versión de API que tenga la cuenta. Solo se leen campos estables de la Checkout Session: `id`, `status`, `payment_status`, `amount_total`, `currency`, `livemode`, `payment_intent`, `metadata`, `client_reference_id`.

## 3. Variables en Vercel (proyecto `tony-aguirre`, entorno Production, tipo Sensitive)

| Variable | Modo prueba | Venta real |
|---|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_…` (o restringida `rk_test_…` con Checkout Sessions: write) | `sk_live_…` / `rk_live_…` |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` del endpoint de prueba | `whsec_…` del endpoint live |
| `PAGOS_REALES` | no definir | `1` |
| `PEDIDOS_CLAVE` | ≥ 32 caracteres aleatorios (obligatoria: sin ella no se crean pedidos) | la misma; no rotarla con pedidos activos |

- Después de cambiarlas, volver a desplegar: `vercel deploy --prod` desde `tony/`.
- Si alguna llave se pegó en un chat o archivo, hay que rotarla.

## 4. Prueba en modo prueba (sin cobros)

Requisito: variables de prueba cargadas y la vista previa abierta con `/merch?acceso=<PREVIEW_KEY>`. La Merch sigue cerrada al público.

1. Carrito con varias tallas y cantidades: 2 × Tony S, 1 × Tony M y 1 × Ranger XL.
   - La tienda debe mostrar Subtotal USD 140.00, Envío USD 8.00 y **Total USD 148.00**.
   - Stripe Checkout debe mostrar las tres líneas con su talla y el mismo total.
2. Datos de envío con un país de la lista. En modo prueba la cobertura puede no estar definida.
3. Pagar con la tarjeta de prueba de Stripe `4242 4242 4242 4242`, fecha futura y cualquier CVC.
4. Comprobar:
   - `/mi-pedido` (en la misma pestaña, o el enlace del correo) muestra «Pagado».
   - En Stripe → Webhooks, la entrega devolvió 200 con `resultado: "pagado"`.
   - Reenviar el mismo evento desde Stripe devuelve `duplicado`.
5. Repetir el pedido, abandonarlo en Checkout y esperar al vencimiento (o expirar la sesión desde el Dashboard). El pedido pasa a «expirado».
6. El correo solo sale si `CORREO_ACTIVO=1`. Esa prueba la hace quien conecte Resend; no activar desde aquí.

Equivalente local, sin Stripe real:

```
DATABASE_URL=postgres://…@localhost:…/tony_pruebas node pruebas/e2e.mjs
```

Son 66 comprobaciones (17 dic) e incluyen los casos de importe/moneda ausentes, `livemode` incorrecto, conciliación, enlace firmado del pedido, correo de pago, envío administrativo y la tienda abierta al público con configuración incompleta o completa.

## 5. Requisitos pendientes para abrir ventas (decisión de Israel / Tony)

1. **Cuenta de Stripe del titular**: país del negocio, datos fiscales y cuenta bancaria de depósito. No se crea por nosotros.
2. **Existencias reales por talla**. En modo real, una variante sin existencia confirmada no se vende. Se cargan en la base:
   `update variantes set stock = <número confirmado> where id = 'playera-<diseño>-<talla>';`
3. **Cobertura de envío**. Sin ella, el checkout real responde 503. Se carga con códigos ISO-2:
   `update ajustes set valor = jsonb_set(valor, '{paises_envio}', '["<ISO>", …]') where clave = 'tienda';`
   Además, confirmar si US$8 por pedido vale para todos esos países.
4. **Precios definitivos** (hoy US$35 por playera y US$8 de envío, valores iniciales indicados por Israel).
5. **Aviso de privacidad y términos de compra** con los datos reales del responsable. No redactarlos con datos supuestos.
6. **Correo transaccional**: Resend verificado y `CORREO_*` configuradas. Lo conecta Israel.
7. **Abrir la Merch**: `MERCH_ESTADO=abierta` y volver a desplegar. Solo con la instrucción explícita de Israel.

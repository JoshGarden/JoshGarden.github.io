# Tony Aguirre · Conectar Stripe (último paso)

Las pruebas locales simulan Stripe y Resend. Antes de abrir, verificar la cuenta de cobro en Stripe, revisar `GET /api/admin/tienda` con autenticación y completar la prueba de compra privada de la sección 4.
Este documento no contiene claves; los valores reales se capturan solo en Vercel.

## 1. Qué hace el código hoy

- **Checkout** (`api/_lib/stripe.js`, REST sin SDK):
  - Usa la versión `2026-11-18.endive` de Stripe y crea una sesión `mode=payment` con `locale=es` y solo tarjeta (`allowed_payment_method_types[0]=card`).
  - Línea por producto+talla: nombre «Producto · Talla X», `unit_amount` y `currency` del servidor, y `metadata.variante_id`/`talla`.
  - Envío fijo por pedido como `shipping_options[0]` (importe de `ajustes.tienda.envio_centavos`).
  - Cada sesión desactiva la conversión automática de Stripe con `adaptive_pricing[enabled]=false` para mostrar los productos y el envío en USD en ambos países.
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
  - Con `rk_test_…` o `sk_test_…` el pedido es de prueba. No descuenta inventario. El correo lleva la marca «Prueba sin cobro» y el folio no aparece en la lista de envíos reales.
  - Con `sk_live_…` / `rk_live_…` el pedido es «real», pero solo si además `PAGOS_REALES=1`. En Vercel solo se admite esa clave en producción. El acceso de vista previa no permite apartar ni pagar antes de abrir la tienda.

## 2. Webhook a registrar en Stripe (Developers → Webhooks → Add endpoint)

- URL exacta: `https://tonyaguirre.com.mx/api/pagos/stripe`
- Eventos (solo estos cuatro):
  - `checkout.session.completed`
  - `checkout.session.async_payment_succeeded`
  - `checkout.session.async_payment_failed`
  - `checkout.session.expired`
- Registrar el destino de producción en la URL anterior. El sandbox usa `https://tonyaguirre.com.mx/api/pagos/stripe-prueba`. Cada uno tiene una firma independiente. El segundo solo procesa pedidos de prueba para el buzón interno autorizado, con el mismo identificador de sesión y sin tocar existencias.
- Usa la versión de API que tenga la cuenta. Solo se leen campos estables de la Checkout Session: `id`, `status`, `payment_status`, `amount_total`, `currency`, `livemode`, `payment_intent`, `metadata`, `client_reference_id`.

## 3. Variables en Vercel (proyecto `tony-aguirre`, tipo Sensitive)

| Variable | Modo prueba | Venta real |
|---|---|---|
| `STRIPE_SECRET_KEY` | `rk_test_…` en Preview, solo Checkout Sessions Write | `sk_live_…` / `rk_live_…` |
| `STRIPE_WEBHOOK_SECRET` | Sin definir | Firma del destino live, en Production |
| `STRIPE_TEST_WEBHOOK_SECRET` | Firma del sandbox, solo en Production para la ruta pública de pruebas | No autentica pagos reales |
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
6. Con `CORREO_ACTIVO=1`, comprobar en el buzón de prueba que llega una sola confirmación y que el botón de estado funciona también en otra pestaña, sin acceso a la vista previa.

Equivalente local, sin Stripe real:

```
node --test pruebas/drop.test.mjs
# Esta suite vacía las tablas de la base local desechable.
DATABASE_URL=postgres://…@localhost:…/tony_pruebas node pruebas/e2e.mjs
```

Las cuatro pruebas de apertura y las 73 comprobaciones del flujo incluyen los casos de importe/moneda ausentes, `livemode` incorrecto, conciliación, enlace firmado del pedido, correo de pago, envío administrativo y la tienda abierta al público con configuración incompleta o completa.

## 5. Antes de abrir ventas

1. Verificar que Stripe haya habilitado cobros y depósitos para el comercio. Conectar las claves del mismo modo y comprobar los cuatro eventos.
2. Cargar las existencias confirmadas por talla. Un total por modelo no determina cuántas piezas hay de cada talla. Antes de abrir, revisar la suma por modelo y comprobar que los apartados descuenten solo la variante elegida.
3. Verificar la cobertura de envío de México y Estados Unidos (`MX` y `US`), el precio de USD 35 por playera y el envío de USD 8 una sola vez por pedido.
4. Revisar los términos de compra y el aviso de privacidad con los datos del responsable.
5. Validar que las confirmaciones de pago de Resend lleven al pedido correcto. Los cambios de envío se registran como se describe en [pedidos.md](pedidos.md).
6. Para la apertura autorizada, configurar `MERCH_ESTADO=abierta` y volver a desplegar. Las rutas públicas de la tienda se mantienen cerradas hasta `DROP_AT`, incluso si el interruptor se prepara antes. La portada consulta al servidor al llegar a cero y solo ofrece el enlace si hay pagos reales y correo habilitados. Si la tienda continúa cerrada, sigue disponible la lista de espera.

## Acceso anticipado de diciembre de 2026

Los enlaces de invitación tienen la forma `/acceso#<código>`. El código se genera con 24 bytes aleatorios en base64url. Vercel guarda en `INVITACIONES_DROP_SHA256` solo las huellas SHA-256 hexadecimales, separadas por comas y distintas por entorno. El cliente borra el fragmento de la URL y lo canjea por POST en el mismo origen. La cookie de acceso es privada y se valida también al cotizar y al crear el pedido. No registrar, guardar en el repositorio ni publicar las invitaciones. Para retirar un enlace, quitar su huella y volver a desplegar. Si es una vista previa protegida, revocar también su enlace compartido en Vercel.

- En producción la tienda pública permanece cerrada hasta el viernes 18 de diciembre a las 19:00 de CDMX. El acceso anticipado permite compras reales. Exige las claves de producción, webhook, confirmación por correo, inventario y cobertura habituales. La sesión de pago y su PaymentIntent llevan la etiqueta `canal=acceso_anticipado`.
- En Preview las invitaciones solo admiten Stripe Sandbox. La confirmación se entrega al buzón interno configurado para las pruebas. La tienda sustituye los datos de envío por ejemplos y no descuenta piezas. Utilizar exclusivamente tarjetas de prueba de Stripe.
- Las invitaciones del drop dejan de funcionar a las 19:00 CDMX. La vista previa editorial y las etiquetas UTM no otorgan permisos de compra anticipada.
- El catálogo conserva la ficha de Ranger. El bloqueo en `api/_lib/tienda.js` impide cotizar o reservar sus cuatro tallas. Las existencias físicas históricas se conservan aparte del stock vendible.

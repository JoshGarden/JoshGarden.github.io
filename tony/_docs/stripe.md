# Tony Aguirre · Stripe Checkout en México

## Tarifa y validación

La tienda cobra en MXN. Cada playera cuesta $699 y el envío obligatorio cuesta $100 una vez por pedido. El servidor calcula importes en centavos. Una playera suma $799, dos suman $1,498. No se aceptan descuentos, conversiones automáticas ni impuestos adicionales en Checkout. El plazo de unas tres semanas termina cuando el pedido sale hacia la paquetería.

La primera lectura del catálogo en producción activa la tarifa bajo bloqueo transaccional. Conserva la configuración anterior en `tienda_usd_v1`, usa `tienda_mx_v1` y actualiza los precios de las doce variantes originales sin tocar las existencias. Los pedidos anteriores se consultan y concilian en su moneda original. Antes de cambiar de versión, comprobar que no queden sesiones antiguas abiertas en Stripe. No restaurar el código USD sobre la tarifa nueva.

1. La API exige país MX de Vercel al crear el pedido, comprueba la dirección y reserva inventario únicamente en ventas reales. Stripe recibe el destino fijado en el pedido y un solo envío. La dirección de facturación es obligatoria.
2. Checkout solicita una autorización manual. Un enlace directo o un webhook de sesión completada no autorizan la captura. El regreso necesita la prueba que devuelve Stripe, una cookie del mismo navegador, el token privado del pedido y geolocalización IP en México.
3. El servidor consulta a Stripe y verifica pedido, sesión, modo, total, desglose, países de envío y facturación, y país emisor tanto del medio de pago como del cargo. Los datos que falten o discrepen impiden la captura. Puede haber una retención bancaria temporal. La IP no acredita presencia física ni descarta VPN.
4. Solo una captura confirmada por Stripe dispara la confirmación real de Resend con el estado del pedido. El cron de producción reconcilia capturas, cancela autorizaciones abandonadas y reintenta correos. El sandbox sin captura no afecta inventario real y los pedidos nuevos de prueba no envían correos.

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
| `STRIPE_SECRET_KEY` | `rk_test_…` en Preview | `sk_live_…` / `rk_live_…` |
| `STRIPE_WEBHOOK_SECRET` | Sin definir | Firma del destino live, en Production |
| `STRIPE_TEST_WEBHOOK_SECRET` | Firma del sandbox, solo en Production para la ruta pública de pruebas | No autentica pagos reales |
| `PAGOS_REALES` | no definir | `1` |
| `PEDIDOS_CLAVE` | ≥ 32 caracteres aleatorios (obligatoria: sin ella no se crean pedidos) | la misma; no rotarla con pedidos activos |

- Después de cambiarlas, volver a desplegar: `vercel deploy --prod` desde `tony/`.
- Si alguna llave se pegó en un chat o archivo, hay que rotarla.

### Cuenta alternativa en producción

El valor `tony-mx` de `PAGOS_REALES` selecciona exclusivamente la pareja de secretos de producción
`TONY_STRIPE_CLAVE` y `TONY_STRIPE_FIRMA`. Conservar las variables anteriores y el destino anterior para los
pedidos históricos. La clave nueva debe ser restringida. Requiere escritura en Checkout Sessions y Payment
Intents, y lectura en Payment Methods y Charges and Refunds. No necesita permisos sobre transferencias.
Registrar los cuatro eventos de la sección 2 en `https://tonyaguirre.com.mx/api/pagos/stripe-mx`.
Esta ruta verifica la firma nueva, la identificación de la tienda y la sesión de un pedido real de Tony
antes de registrar cualquier evento. El modo de pruebas mantiene su propia firma y destino.

Antes de activar, verificar en el Dashboard que los pagos estén activos y que el calendario de transferencias al banco
sea manual. El calendario se aplica a toda la cuenta y es independiente de la captura de tarjeta. Para pausar nuevas
compras, cambiar `PAGOS_REALES` a `0` y volver a desplegar. Antes de cambiar de comercio, conciliar las sesiones
abiertas y revisar las autorizaciones pendientes en el comercio de origen.

## Prueba sin dinero real

- Usar exclusivamente el entorno de pruebas de Tony Aguirre Merch. La llave de la integración necesita escritura en Checkout Sessions y Payment Intents para capturar y cancelar.
- Comprobar con la tarjeta de prueba de México 4000 0048 4000 8001. Usar una fecha futura, CVC ficticio, dirección y facturación mexicanas. Confirmar captura única, desglose y enlace de seguimiento.
- Con las tarjetas de prueba de EE. UU. 4242 4242 4242 4242 y Canadá 4000 0012 4000 0000 se espera cancelación sin captura, aun si la facturación es mexicana. Comprobar también la dirección y el país de la solicitud por separado.
- Ejecutar las pruebas integrales solo sobre una base desechable de loopback llamada tony_pruebas. El comando npm run prueba vacía sus tablas. Las otras pruebas se ejecutan con node --test pruebas/*.test.mjs.
- Antes de habilitar pagos reales comprobar también los permisos de la llave de producción, inventario y correo. Mantener el interruptor PAGOS_REALES apagado si faltan permisos. Usar el proyecto tony-aguirre de Vercel, raíz tony y la rama master.

## Acceso anticipado de diciembre de 2026

Los enlaces de invitación tienen la forma `/acceso#<código>`. El código se genera con 24 bytes aleatorios en base64url. Vercel guarda en `INVITACIONES_DROP_SHA256` solo las huellas SHA-256 hexadecimales, separadas por comas y distintas por entorno. El cliente borra el fragmento de la URL y lo canjea por POST en el mismo origen. La cookie de acceso es privada y se valida también al cotizar y al crear el pedido. No registrar, guardar en el repositorio ni publicar las invitaciones. Para retirar un enlace, quitar su huella y volver a desplegar. Si es una vista previa protegida, revocar también su enlace compartido en Vercel.

- En producción la tienda pública permanece cerrada hasta el viernes 18 de diciembre a las 19:00 de CDMX. El acceso anticipado permite compras reales. Exige las claves de producción, webhook, confirmación por correo, inventario y cobertura habituales. La sesión de pago y su PaymentIntent llevan la etiqueta `canal=acceso_anticipado`.
- En Preview las invitaciones solo admiten Stripe Sandbox. La confirmación de prueba aparece en pantalla. La tienda sustituye los datos de envío por ejemplos y no descuenta piezas. Utilizar exclusivamente tarjetas de prueba de Stripe.
- Las invitaciones del drop dejan de funcionar a las 19:00 CDMX. La vista previa editorial y las etiquetas UTM no otorgan permisos de compra anticipada.
- El catálogo conserva la ficha de Ranger. El bloqueo en `api/_lib/tienda.js` impide cotizar o reservar sus cuatro tallas. Las existencias físicas históricas se conservan aparte del stock vendible.

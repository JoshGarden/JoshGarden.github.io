# Tony Aguirre · Lista de espera

No contiene secretos ni correos: las llaves viven solo en Vercel (proyecto `tony-aguirre`, variables *Sensitive*).

## Qué se guarda (Neon `tony-aguirre-db`, tabla `suscriptores`)

El formulario solo pide el correo, así que no se guarda nombre ni ningún otro dato personal.

| Columna | Qué es |
|---|---|
| `email` | El correo tal como se escribió (sin espacios alrededor). |
| `email_norm` | Minúsculas y sin espacios. Es **único**: el mismo correo con otras mayúsculas responde «existente» y no se duplica. |
| `creado` | Fecha y hora del registro. |
| `origen` | Sitio desde el que se envió: `tonyaguirre.com.mx` o `joshgarden.github.io`. |
| `ip_hash` | Huella con sal de la IP, solo para limitar abusos. La IP no se guarda. |
| `correo_estado` | `pendiente` / `enviando` / `enviado` / `fallido`. |
| `correo_intentos` | Número de intentos de envío. |
| `correo_enviado` | Fecha y hora del envío aceptado. |
| `correo_proveedor_id` | ID del correo en Resend. |
| `correo_error` | Último error de envío, si hubo. |

**Cómo funciona el registro**
- El alta se guarda **antes** de intentar el correo. Si Resend falla, el registro queda guardado y el estado pasa a `fallido`.
- El cron (cada 15 min) reintenta con la misma clave de idempotencia (`suscriptores-<id>`), así que Resend no duplica la confirmación.
- Nada depende del navegador: la página no usa `localStorage` ni cookies para la lista. Todo vive en la base.

## Correo de confirmación

- **Plantilla**: `api/_lib/plantillas.js` → `correoSuscripcion`.
- **Imágenes**: `assets/correo/*.jpg`, compuestas con los assets reales del sitio. Se sirven por HTTPS desde `tonyaguirre.com.mx`.
- **Fecha del drop**: sale de `DROP_AT`, igual que la cuenta regresiva. Si la variable no existe, se usa la de `DROP_POR_DEFECTO` en `api/_lib/seguridad.js`. Cambiar `DROP_AT` en Vercel requiere volver a desplegar.
- **Vista previa**: `_docs/vista-correo/`, regenerable con `node scripts/vista-correo.mjs _docs/vista-correo ../../assets/correo`. No envía nada.
- **Envío de prueba controlado** (no toca el registro ni reenvía a la lista):

  ```
  curl -X POST https://tonyaguirre.com.mx/api/admin/correo-prueba \
    -H "authorization: Bearer $ADMIN_KEY" -H 'content-type: application/json' \
    -d '{"email":"hola@tonyaguirre.com.mx"}'
  ```

  - Solo acepta correos que ya están en la lista y que son del dominio del remitente (`@tonyaguirre.com.mx`).
  - Máximo 3 por hora. El asunto lleva «[Prueba]».

## Cómo consultar o exportar la lista (solo con autorización)

1. **CSV de administración**:
   - `GET https://tonyaguirre.com.mx/api/admin/suscriptores` con `Authorization: Bearer <ADMIN_KEY>`.
   - Sin la llave responde 401.
   - Columnas: email, normalizado, registro, origen, estado, fecha e ID del envío.
   - Las celdas que empiezan con `= + - @` se neutralizan para Excel/Sheets.

   ```
   curl -H "authorization: Bearer $ADMIN_KEY" https://tonyaguirre.com.mx/api/admin/suscriptores -o lista.csv
   ```

2. **Consola de Neon**: Vercel → proyecto `tony-aguirre` → Storage → `tony-aguirre-db` → *Open in Neon* → SQL Editor. Solo para quien tenga acceso a la cuenta.

**Dónde está `ADMIN_KEY`:**
- Es una variable *Sensitive* de Vercel, así que no se puede volver a leer.
- Si se pierde o se compartió, genera una nueva, guárdala en Vercel (Production) y vuelve a desplegar. La anterior deja de servir.
- No la pongas en el repositorio, en chats ni en URLs.

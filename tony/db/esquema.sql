-- Esquema de Tony Aguirre (Postgres / Neon). Idempotente: se puede aplicar varias veces.

create table if not exists suscriptores (
  id                  bigint generated always as identity primary key,
  email               text not null,
  email_norm          text not null unique,
  origen              text not null default 'web',
  ip_hash             text,
  creado              timestamptz not null default now(),
  -- Correo de confirmación: separado del alta para reintentar sin duplicar.
  correo_estado       text not null default 'pendiente'
                      check (correo_estado in ('pendiente','enviando','enviado','fallido','omitido')),
  correo_intentos     int not null default 0,
  correo_error        text,
  correo_reclamado    timestamptz,
  correo_enviado      timestamptz,
  correo_proveedor_id text
);

-- Límite de peticiones por clave (IP con hash, global, etc.).
create table if not exists limites (
  clave   text primary key,
  ventana timestamptz not null,
  conteo  int not null
);

create table if not exists productos (
  id          text primary key,
  nombre      text not null,
  imagen      text not null,
  descripcion text,
  orden       int not null default 0,
  activo      boolean not null default false
);

create table if not exists variantes (
  id              text primary key,
  producto_id     text not null references productos(id),
  talla           text not null,
  orden           int not null default 0,
  precio_centavos int check (precio_centavos > 0),
  -- stock null = existencias sin confirmar: solo se puede probar en modo prueba, nunca vender en real.
  stock           int check (stock >= 0),
  activo          boolean not null default false,
  unique (producto_id, talla)
);

create table if not exists ajustes (
  clave       text primary key,
  valor       jsonb not null,
  actualizado timestamptz not null default now()
);

create table if not exists pedidos (
  id                  uuid primary key default gen_random_uuid(),
  folio               text not null unique,
  token_hash          text not null,
  estado              text not null check (estado in ('pendiente_pago','pagado','en_revision','expirado','cancelado')),
  modo                text not null check (modo in ('prueba','real')),
  email               text not null,
  nombre              text not null,
  telefono            text,
  direccion           jsonb not null,
  subtotal_centavos   int not null,
  envio_centavos      int not null,
  total_centavos      int not null,
  moneda              text not null default 'mxn',
  reserva_expira      timestamptz not null,
  pasarela            text,
  pasarela_sesion     text unique,
  pasarela_url        text,
  pasarela_pago       text,
  requiere_revision   text,
  creado              timestamptz not null default now(),
  pagado_en           timestamptz,
  actualizado         timestamptz not null default now(),
  correo_estado       text not null default 'pendiente'
                      check (correo_estado in ('pendiente','enviando','enviado','fallido','omitido')),
  correo_intentos     int not null default 0,
  correo_error        text,
  correo_reclamado    timestamptz,
  correo_enviado      timestamptz,
  correo_proveedor_id text
);
create index if not exists pedidos_estado_reserva on pedidos (estado, reserva_expira);

create table if not exists pedido_lineas (
  pedido_id                uuid not null references pedidos(id) on delete cascade,
  variante_id              text not null references variantes(id),
  producto_nombre          text not null,
  talla                    text not null,
  imagen                   text,
  cantidad                 int not null check (cantidad > 0),
  precio_unitario_centavos int not null,
  importe_centavos         int not null,
  stock_descontado         boolean not null default false,
  primary key (pedido_id, variante_id)
);

-- Eventos de la pasarela ya procesados (idempotencia del webhook).
create table if not exists eventos_pasarela (
  id        text primary key,
  tipo      text not null,
  recibido  timestamptz not null default now(),
  resultado text
);

-- 2026-12-08: estado «en_revision» = Stripe avisó un pago que no cuadra (importe, moneda, sesión o modo).
-- No es compra confirmada: no se envía correo de pagado ni se surte hasta revisarlo a mano.
alter table pedidos drop constraint if exists pedidos_estado_check;
alter table pedidos add constraint pedidos_estado_check
  check (estado in ('pendiente_pago','pagado','en_revision','expirado','cancelado'));
-- Datos del evento (sin datos personales) para poder revisar a mano.
alter table eventos_pasarela add column if not exists pedido_id uuid;
alter table eventos_pasarela add column if not exists detalle jsonb;

alter table pedidos add column if not exists envio_estado text not null default 'pendiente'
  check (envio_estado in ('pendiente','preparando','enviado','entregado'));
alter table pedidos add column if not exists envio_paqueteria    text;
alter table pedidos add column if not exists envio_guia          text;
alter table pedidos add column if not exists envio_rastreo_url   text;
alter table pedidos add column if not exists envio_preparando_en timestamptz;
alter table pedidos add column if not exists envio_enviado_en    timestamptz;
alter table pedidos add column if not exists envio_entregado_en  timestamptz;
alter table pedidos add column if not exists envio_actualizado   timestamptz;

-- Cada etapa que registra un administrador (quién la vio y cuándo, para no depender de la memoria).
create table if not exists pedido_envio_historial (
  id          bigint generated always as identity primary key,
  pedido_id   uuid not null references pedidos(id) on delete cascade,
  estado      text not null,
  paqueteria  text,
  guia        text,
  rastreo_url text,
  nota        text,
  creado      timestamptz not null default now()
);
create index if not exists pedido_envio_historial_pedido on pedido_envio_historial (pedido_id, creado);

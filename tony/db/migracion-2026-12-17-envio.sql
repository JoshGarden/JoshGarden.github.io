-- 2026-12-17 · Preparación y envío del pedido (SOLO ADITIVA: columnas nuevas e historial; no borra ni cambia datos).
-- Idempotente. Aplicar ANTES de desplegar el código que la usa:
--   psql "$DATABASE_URL" -f db/migracion-2026-12-17-envio.sql
-- (también está al final de db/esquema.sql, así que `node scripts/migrar.mjs` la aplica igual).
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

// Interruptor de cierre del drop (sold out). Mientras sea true:
// /api/config responde venta:false + soldout:true y /api/tienda/pedido rechaza pedidos nuevos.
// Para reabrir: cambia a false (o revierte este cambio) y deja que Vercel redespliegue.
export const VENTA_CERRADA = true;

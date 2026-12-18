// El plazo termina al entregar el paquete a la paquetería. No es una fecha de entrega.
export function avisoEnvio(modo) {
  const inicio = modo === 'prueba' ? 'En una compra real, el pedido sale' : 'Tu pedido saldrá';
  return inicio + ' aproximadamente 3 semanas después de que confirmemos el pago. El tiempo de traslado depende de la paquetería y del destino.';
}

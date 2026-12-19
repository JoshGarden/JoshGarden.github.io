import { recibirStripe } from '../_lib/eventos-stripe.js';

// El destino nuevo es independiente de los webhooks anteriores y del sandbox.
export const POST = request => recibirStripe(request, {
  secreto: process.env.TONY_STRIPE_FIRMA?.trim(),
  soloTonyMX: true,
});

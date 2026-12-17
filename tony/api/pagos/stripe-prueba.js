import { recibirStripe } from '../_lib/eventos-stripe.js';

// Solo eventos de Stripe Sandbox con firma independiente y destino de pruebas controlado.
export const POST = request => recibirStripe(request, {
  secreto: process.env.STRIPE_TEST_WEBHOOK_SECRET,
  sandbox: true,
});

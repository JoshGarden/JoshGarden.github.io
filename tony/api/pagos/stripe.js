import { recibirStripe } from '../_lib/eventos-stripe.js';

export const POST = request => recibirStripe(request, { secreto: process.env.STRIPE_WEBHOOK_SECRET });

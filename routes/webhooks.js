import express from 'express';
import { getDataStore } from '../database/data-store.js';
import { paymentConfiguration } from '../services/payment-contract.js';
import { createPaymentWebhook } from '../services/payment-webhook.js';
import { createCustomerNotifier, messages } from '../services/customer-notify.js';

const getConfig = () => paymentConfiguration({ mode: process.env.PAYMONGO_MODE, secretKey: process.env.PAYMONGO_SECRET_KEY,
  dataProjectId: getDataStore().projectId,
  webhookSecret: process.env.PAYMONGO_WEBHOOK_SECRET, nodeEnv: process.env.NODE_ENV });
// Check the payment settings at startup and report a problem loudly, but keep the API
// running: a wrong PayMongo key must stop payments (each payment request answers
// 503 PAYMENT_CONFIG), never sign-in or the catalog. Previews have no PayMongo keys.
if (process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV !== 'preview') {
  try { getConfig(); } catch (error) {
    console.error('[PAYMENT CONFIG] Payments are disabled until the PayMongo settings are fixed:', error?.code || 'PAYMENT_CONFIG');
  }
}
const router = express.Router();
router.post('/paymongo', createPaymentWebhook({ getDb: () => getDataStore(), getConfig,
  report: issue => console.error('[PAYMENT WEBHOOK]', issue), notifier: createCustomerNotifier(), messages }));
export default router;

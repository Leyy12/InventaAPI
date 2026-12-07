import express from 'express';
import { getDataStore, FieldPath } from '../database/data-store.js';
import { getAuth } from '../services/supabase-auth.js';
import { createApiKeyHandlers } from '../services/api-key-management.js';
import { createApiHistoryHandler, createApiHistoryDeleteHandler } from '../services/api-history.js';
import { createCustomerNotifier, messages } from '../services/customer-notify.js';
import { getSecurityAlerts } from '../services/security-alerts.js';
import { allowFields } from '../services/response-format.js';
import { requireRecentMfa } from '../services/mfa-step-up.js';

const router = express.Router();
// Creating, replacing and revoking a key need a recent authenticator code (two-factor accounts).
const recentMfa = requireRecentMfa({ verifyIdToken: token => getAuth().verifyIdToken(token) });
const handlers = createApiKeyHandlers({
  monthlyCutoverAt: process.env.FREE_MONTHLY_QUOTA_CUTOVER_AT,
  vaultSecret: process.env.API_KEY_ENCRYPTION_SECRET,
  getDb: () => getDataStore(),
  verifyIdToken: (token, checkRevoked) => getAuth().verifyIdToken(token, checkRevoked),
  notifier: createCustomerNotifier(), messages, alerts: getSecurityAlerts,
});

// Every handler verifies the bearer token, derives identity, and checks ownership.
// userId and userEmail are sent by older dashboards and ignored (the sign-in decides).
router.post('/generate', allowFields(['keyName', 'linkedProductIds', 'linkedVariantSelections', 'linkedProducts', 'userId', 'userEmail']), recentMfa, handlers.create);
router.post('/add-products', allowFields(['linkedProductIds', 'linkedVariantSelections', 'linkedProducts']), handlers.addProducts);
router.get('/', handlers.list);
router.get('/history', createApiHistoryHandler({
  getDb: () => getDataStore(),
  verifyIdToken: (token, checkRevoked) => getAuth().verifyIdToken(token, checkRevoked),
  documentId: FieldPath.documentId(),
}));
// Delete rows from the customer's own history view ({ ids } or { all: true }).
router.post('/history/delete', allowFields(['all', 'ids']), createApiHistoryDeleteHandler({
  getDb: () => getDataStore(),
  verifyIdToken: (token, checkRevoked) => getAuth().verifyIdToken(token, checkRevoked),
}));
// Apps (websites / servers) detected using the account's keys; block or unblock one.
router.get('/consumers', handlers.consumers);
router.patch('/consumers/:consumerId', allowFields(['blocked']), handlers.blockConsumer);
router.get('/:id', handlers.view);
router.get('/:id/secret', handlers.reveal);
router.post('/:id/replace', allowFields([]), recentMfa, handlers.replace);
router.patch('/:id/products', allowFields(['linkedProductIds', 'linkedVariantSelections', 'linkedProducts', 'expectedScopeVersion']), handlers.products);
router.patch('/:id', handlers.rename);
// Preserve the existing DELETE-as-revocation contract; account usage is never deleted.
router.delete('/:id', recentMfa, handlers.revoke);

export default router;

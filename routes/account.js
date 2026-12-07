import express from 'express';
import { getAuth } from '../services/supabase-auth.js';
import { getDataStore } from '../database/data-store.js';
import { createAccountDeletionHandler } from '../services/account-deletion.js';
import { createAccountUsageHandler } from '../services/usage-metrics.js';
import { allowFields } from '../services/response-format.js';
import { requireRecentMfa } from '../services/mfa-step-up.js';
const router = express.Router();
router.post('/deletion', allowFields(['confirm']),
  requireRecentMfa({ verifyIdToken: token => getAuth().verifyIdToken(token) }), createAccountDeletionHandler({ getDb: () => getDataStore(),
  verifyIdToken: (token, revoked) => getAuth().verifyIdToken(token, revoked),
  deleteAuthUser: uid => getAuth().deleteUser(uid) }));
// Request counts of the signed-in account: daily totals, per key, per endpoint, per status.
router.get('/usage', createAccountUsageHandler({ verifyIdToken: token => getAuth().verifyIdToken(token) }));
export default router;

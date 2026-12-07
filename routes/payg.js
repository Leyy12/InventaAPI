import express from 'express';
import { getAuth } from '../services/supabase-auth.js';
import { getDataStore } from '../database/data-store.js';
import { createPaygHandlers } from '../services/payg-credits.js';
import { allowFields } from '../services/response-format.js';

// Pay as you go: the signed-in account's balance and spending cap. Top-ups go
// through /api/v1/checkout/create-gcash with plan payg_100, payg_500 or payg_1000.
const router = express.Router();
const handlers = createPaygHandlers({ getDb: () => getDataStore(), verifyIdToken: token => getAuth().verifyIdToken(token) });
router.get('/', handlers.get);
router.put('/cap', allowFields(['monthlyCapCentavos']), handlers.setCap);
export default router;

import express from 'express';
import { getDataStore } from '../database/data-store.js';
import { verifyAuthToken } from '../middleware/auth.js';
import { allowFields } from '../services/response-format.js';

// The signed-in user's own notifications. The dashboards read them through the data
// API (/api/v1/client-db); these routes are kept for API clients.
// Before December 2026 these routes needed no sign-in and took any user_email, so
// anyone could read or delete another account's notifications. Now every route needs
// a sign-in and only reaches notifications whose owner is the caller: `userId` (current
// records) or, for older records, `user_email` equal to the caller's own email.
const router = express.Router();
router.use(verifyAuthToken);

const MAX_LIMIT = 100;
const lower = value => String(value || '').trim().toLowerCase();
const owns = (record, auth) => record?.userId === auth.uid
  || (!!auth.email && lower(record?.user_email) === lower(auth.email));
const isRead = record => record?.read === true || record?.is_read === true;
const toIso = value => value?.toDate?.()?.toISOString?.() ?? value ?? null;
const view = doc => {
  const data = doc.data();
  return { id: doc.id, ...data, read: isRead(data), created_at: toIso(data.createdAt ?? data.created_at), read_at: toIso(data.read_at) };
};
const failed = (res, message) => res.status(500).json({ code: 'NOTIFICATIONS_UNAVAILABLE', message });

async function ownNotifications(db, auth) {
  const byUid = await db.collection('notifications').where('userId', '==', auth.uid).get();
  const byEmail = auth.email ? await db.collection('notifications').where('user_email', '==', auth.email).get() : { docs: [] };
  const seen = new Map();
  for (const doc of [...byUid.docs, ...byEmail.docs]) if (owns(doc.data(), auth)) seen.set(doc.id, doc);
  return [...seen.values()];
}

// GET /api/v1/notifications?unread_only=true&limit=50
router.get('/', async (req, res) => {
  const unknown = Object.keys(req.query || {}).filter(key => !['unread_only', 'limit', 'user_email'].includes(key));
  if (unknown.length) return res.status(400).json({ code: 'UNKNOWN_FIELD', message: `Unknown query parameter: ${unknown.join(', ')}.` });
  if (req.query.user_email !== undefined && lower(req.query.user_email) !== lower(req.authUser.email)) {
    return res.status(403).json({ code: 'FORBIDDEN', message: 'You can only read your own notifications.' });
  }
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return res.status(400).json({ code: 'INVALID_LIMIT', message: `limit must be a whole number from 1 to ${MAX_LIMIT}.` });
  }
  try {
    const all = (await ownNotifications(getDataStore(), req.authUser)).map(view)
      .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    const list = (req.query.unread_only === 'true' ? all.filter(n => !n.read) : all).slice(0, limit);
    return res.json({ success: true, notifications: list, count: list.length, unread_count: all.filter(n => !n.read).length });
  } catch (error) {
    console.error('[Notifications API] read failed:', error);
    return failed(res, 'Notifications are unavailable right now.');
  }
});

// PUT /api/v1/notifications/mark-all-read
router.put('/mark-all-read', allowFields(['user_email']), async (req, res) => {
  if (req.body?.user_email !== undefined && lower(req.body.user_email) !== lower(req.authUser.email)) {
    return res.status(403).json({ code: 'FORBIDDEN', message: 'You can only change your own notifications.' });
  }
  try {
    const db = getDataStore();
    const unread = (await ownNotifications(db, req.authUser)).filter(doc => !isRead(doc.data()));
    const at = new Date().toISOString();
    if (unread.length) {
      const batch = db.batch();
      for (const doc of unread) batch.update(doc.ref, { read: true, is_read: true, read_at: at });
      await batch.commit();
    }
    return res.json({ success: true, updated: unread.length, message: `Marked ${unread.length} notifications as read` });
  } catch (error) {
    console.error('[Notifications API] mark all failed:', error);
    return failed(res, 'Notifications could not be updated right now.');
  }
});

// One notification the caller owns; someone else's answers 404, like a missing one,
// so ids cannot be probed.
async function owned(req, res) {
  const ref = getDataStore().collection('notifications').doc(String(req.params.id).slice(0, 200));
  const doc = await ref.get();
  if (!doc.exists || !owns(doc.data(), req.authUser)) {
    res.status(404).json({ code: 'NOT_FOUND', message: 'Notification not found.' });
    return null;
  }
  return ref;
}

// PUT /api/v1/notifications/:id/read
router.put('/:id/read', allowFields([]), async (req, res) => {
  try {
    const ref = await owned(req, res);
    if (!ref) return undefined;
    await ref.update({ read: true, is_read: true, read_at: new Date().toISOString() });
    return res.json({ success: true, message: 'Notification marked as read' });
  } catch (error) {
    console.error('[Notifications API] mark read failed:', error);
    return failed(res, 'The notification could not be updated right now.');
  }
});

// DELETE /api/v1/notifications/:id
router.delete('/:id', async (req, res) => {
  try {
    const ref = await owned(req, res);
    if (!ref) return undefined;
    await ref.delete();
    return res.json({ success: true, message: 'Notification deleted' });
  } catch (error) {
    console.error('[Notifications API] delete failed:', error);
    return failed(res, 'The notification could not be deleted right now.');
  }
});

export default router;

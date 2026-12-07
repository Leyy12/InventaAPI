// One response format for every endpoint, added on top of what each route sends:
//   success: { success: true, ...data }
//   error:   { success: false, error, code, message, ...details }
// Fields are only ever added, never renamed or removed, so existing clients that read
// `error` (a code on /daas, a sentence on most /api routes) or `code` keep working.
// `code` is a stable machine-readable code (added as UPPER_SNAKE when a route sent
// none) and `message` is a sentence for people.

const CODE = /^[A-Z][A-Z0-9_]+$/u;
export const DEFAULT_CODES = Object.freeze({
  400: 'BAD_REQUEST', 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT', 413: 'PAYLOAD_TOO_LARGE', 415: 'UNSUPPORTED_MEDIA_TYPE', 422: 'UNPROCESSABLE', 429: 'RATE_LIMITED',
  500: 'INTERNAL_ERROR', 502: 'BAD_GATEWAY', 503: 'UNAVAILABLE', 504: 'TIMEOUT',
});
const DEFAULT_MESSAGES = Object.freeze({
  400: 'The request is not valid.', 401: 'Sign in or send a valid API key.', 403: 'You do not have access to this.',
  404: 'Not found.', 409: 'This conflicts with the current state.', 413: 'The request body is too large.',
  429: 'Too many requests. Please try again later.', 500: 'An internal server error occurred.',
  503: 'The service is temporarily unavailable. Please try again later.',
});
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !Buffer.isBuffer(value);
const fallbackCode = status => DEFAULT_CODES[status] || (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
const fallbackMessage = status => DEFAULT_MESSAGES[status] || (status >= 500 ? DEFAULT_MESSAGES[500] : DEFAULT_MESSAGES[400]);

export function formatBody(status, body) {
  if (!plain(body)) return body;
  if (status < 400) return 'success' in body ? body : { success: true, ...body };
  const error = typeof body.error === 'string' ? body.error : undefined;
  // An existing code is kept exactly (the data API uses codes like "permission-denied").
  const code = typeof body.code === 'string' && body.code ? body.code
    : error && CODE.test(error) ? error : fallbackCode(status);
  const message = typeof body.message === 'string' && body.message ? body.message
    : error && !CODE.test(error) ? error : fallbackMessage(status);
  return { ...body, success: false, error: body.error !== undefined && body.error !== null ? body.error : message, code, message };
}

export function responseFormat(req, res, next) {
  const json = res.json.bind(res);
  res.json = body => json(formatBody(res.statusCode, body));
  next();
}

// Unknown paths under /api and /daas answer JSON, not Express's HTML page.
export function notFound(req, res) {
  res.status(404).json({ code: 'NOT_FOUND', message: `No endpoint for ${req.method} ${String(req.originalUrl || req.url).split("?")[0].slice(0, 200)}.` });
}

// Last error handler. Body-parsing failures are the caller's mistake (400/413/415),
// not server errors; anything else is a 500 with the details in the log only.
export function errorHandler(log = console) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, next) => {
    if (res.headersSent) return req.socket?.destroy?.();
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) {
      log.error?.('[SERVER ERROR]', err?.stack || err);
      return res.status(500).json({ code: 'INTERNAL_ERROR',
        error: 'An internal server error occurred. Transaction halted for data safety.',
        message: 'An internal server error occurred. Transaction halted for data safety.' });
    }
    const known = { 'entity.parse.failed': ['INVALID_JSON', 'The request body is not valid JSON.'],
      'entity.too.large': ['PAYLOAD_TOO_LARGE', 'The request body is too large.'],
      'encoding.unsupported': ['UNSUPPORTED_ENCODING', 'The request body encoding is not supported.'] }[err.type];
    return res.status(status).json({ code: known?.[0] || fallbackCode(status), message: known?.[1] || fallbackMessage(status) });
  };
}

// Write endpoints: the body must be a JSON object and may only contain these fields.
// Unknown fields are refused with 400 UNKNOWN_FIELD instead of being silently ignored.
export function allowFields(fields, { required = [] } = {}) {
  const allowed = new Set(fields);
  return (req, res, next) => {
    const body = req.body === undefined ? {} : req.body;
    if (!plain(body)) return res.status(400).json({ code: 'INVALID_BODY', message: 'The request body must be a JSON object.' });
    const unknown = Object.keys(body).filter(key => !allowed.has(key));
    if (unknown.length) {
      return res.status(400).json({ code: 'UNKNOWN_FIELD', message: `Unknown field${unknown.length > 1 ? 's' : ''}: ${unknown.slice(0, 5).join(', ')}.`,
        fields: unknown.slice(0, 20), allowed: [...allowed] });
    }
    const missing = required.filter(key => body[key] === undefined || body[key] === null || body[key] === '');
    if (missing.length) return res.status(400).json({ code: 'MISSING_FIELD', message: `Missing field${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}.`, fields: missing });
    return next();
  };
}

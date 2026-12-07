import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { createIpRateLimiter, trustedRateLimitIp } from './services/rate-limit-client-ip.js';
import { createSystemPolicyMiddleware, createSystemSettingsHandlers } from './services/system-settings.js';
import { getDataStore } from './database/data-store.js';
import { createDeveloperPortalHandler } from './services/developer-portal.js';
import 'dotenv/config';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Data (Supabase Postgres) and sign-in (Supabase Auth) connect on first use; nothing to start here.

// Import routers
import authRouter from './routes/auth.js';
import productsRouter from './routes/products.js';
import catalogManagementRouter from './routes/catalog-management.js';
import { customerSubmissionsRouter, adminSubmissionsRouter } from './routes/product-submissions.js';
import productMediaRouter from './routes/product-media.js';
import daasRouter from './routes/daas.js';
import apiKeysRouter from './routes/apikeys.js';
import notificationsRouter from './routes/notifications.js';
import webhooksRouter from './routes/webhooks.js';
import checkoutRouter from './routes/checkout.js';
import accountRouter from './routes/account.js';
import paygRouter from './routes/payg.js';
import freetrialRouter from './routes/freetrial.js';
import adminRouter from './routes/admin.js';
import contactRouter from './routes/contact.js';
import customerInsightsRouter from './routes/customer-insights.js';
import reportsRouter from './routes/reports.js';
import playgroundRouter from './routes/playground.js';
import clientDbRouter from './routes/client-db.js';
import cronRouter from './routes/cron.js';
import { responseFormat, notFound, errorHandler } from './services/response-format.js';
import { LIMITS, APP_IP_LIMIT, DAAS_IP_LIMIT, JSON_BODY_LIMIT, WEBHOOK_BODY_LIMIT } from './functions/system-limits.mjs';





const app = express();
const PORT = process.env.API_PORT || 5000;


// --- Security Middleware Integration ---
// 1. Helmet: Secure HTTP headers to prevent XSS, clickjacking, and MIME-sniffing
app.use(helmet({
    hsts: false, // Disable HSTS for local development to prevent ERR_CONNECTION_REFUSED on localhost
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com"],
            imgSrc: ["'self'", "data:", "https://images.unsplash.com"],
            connectSrc: ["'self'", `http://localhost:${PORT}`]
        }
    }
}));

// 2. CORS: Restrict cross-origin communications to approved origins
// Allow both customer dashboard (3000) and admin panel (3001)
const allowedOrigins = [
    'http://localhost:3000',  // Customer Dashboard (local)
    'http://localhost:3001',  // Admin Panel (local)
    'http://127.0.0.1:3000',
    'http://127.0.0.1:3001',
    // Production: inventaapi.shop and its subdomains (www, admin), plus Vercel domains
    /^https:\/\/(?:[a-z0-9-]+\.)?inventaapi\.shop$/,
    /\.vercel\.app$/,         // Any *.vercel.app subdomain
    /^https:\/\/inventa/,     // Any custom inventa* domain
];

// DaaS is a public integration surface. Its wildcard origin policy is
// intentionally non-credentialed; API authentication still uses x-api-key.
const daasCors = cors({
    origin: '*',
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key'],
    // Browser apps may read the allowance headers (services/usage-metrics.js).
    exposedHeaders: ['X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'Retry-After']
});
app.use('/daas/v1', daasCors);
// One response format everywhere (services/response-format.js); before the rate
// limiters so their 429s use it too.
app.use(responseFormat);

const restrictedCors = cors({
    origin: function(origin, callback) {
        // Allow requests with no origin (mobile apps, Postman, curl, server-to-server)
        if (!origin) return callback(null, true);
        
        const allowed = allowedOrigins.some(o => {
            if (typeof o === 'string') return o === origin;
            if (o instanceof RegExp) return o.test(origin);
            return false;
        });
        
        if (allowed) {
            callback(null, true);
        } else {
            console.warn('[CORS] Blocked request from origin:', origin);
            callback(new Error('Not allowed by CORS'));
        }
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'x-api-key', 'Idempotency-Key'],
    credentials: true
});

// DaaS has already received its route-specific policy. Skipping the restricted
// policy here prevents it from rejecting external origins before authentication.
app.use((req, res, next) => {
    if (req.path === '/daas/v1' || req.path.startsWith('/daas/v1/')) return next();
    return restrictedCors(req, res, next);
});

// 3. Express Rate Limit: Prevent Denial of Service (DoS) and brute-force scanning
// Policy runs before quota use, business mutations, raw uploads and audits.
// Admin recovery, authentication and payment settlement never enter this gate.
// The dashboard and admin apps call /api/ about 9 times per page load, and people in
// one store or office share an IP, so 60 a minute signed them out after a few clicks.
// The public product API (/daas/) keeps 60 a minute; plan quotas still apply to it.
const appLimits = createIpRateLimiter({
    ...APP_IP_LIMIT,
    publicImages: true,
    message: `Too many requests. Please try again after 1 minute. Maximum ${APP_IP_LIMIT.max} requests per minute.`,
});
const daasLimits = createIpRateLimiter({
    ...DAAS_IP_LIMIT,
});
app.use('/api/', appLimits.verifyClientIp, appLimits.limiter);
app.use('/daas/', daasLimits.verifyClientIp, daasLimits.limiter);
app.use(createSystemPolicyMiddleware({ getDb: () => getDataStore() }));

// 4. Data Compression: Ensure JSON responses are lightweight for Mobile Computing
app.use(compression());

// ─────────────────────────────────────────────────────────────────────────────
// WEBHOOK RAW BODY CAPTURE
// PayMongo signature verification requires the raw (un-parsed) request body.
// We attach it to req.rawBody via the verify callback BEFORE express.json()
// processes the body. This ONLY applies to the /api/webhooks/* path.
// ─────────────────────────────────────────────────────────────────────────────
app.use('/api/webhooks', express.json({
    limit: WEBHOOK_BODY_LIMIT,
    verify: (req, res, buf) => {
        req.rawBody = buf.toString('utf8');
    },
}));

// Bounded raw photo transport precedes JSON; no base64 media in documents.
app.use('/api/v1/product-media', productMediaRouter);

// Express body parsers (for all other routes)
app.use(express.json({ limit: JSON_BODY_LIMIT })); // Support larger base64 images if needed
app.use(express.urlencoded({ extended: true, limit: JSON_BODY_LIMIT }));

// --- Request Logging for Security Auditing ---
app.use((req, res, next) => {
    // Legacy consumers may still send apiKey in the query; never log queries.
    console.log(`[AUDIT] ${new Date().toISOString()} - ${req.method} ${req.path} - IP: ${trustedRateLimitIp(req) ?? 'unverified'}`);
    next();
});

// --- API Routing Hookup (Version 1) ---
app.get('/api/v1/limits', (_req, res) => res.set('Cache-Control', 'public, max-age=300').json(LIMITS));
app.get('/api/v1/system/status', createSystemSettingsHandlers({ getDb: () => getDataStore() }).publicStatus);
app.use('/api/v1/auth', authRouter);
app.use('/api/v1/products', productsRouter);
app.use('/api/v1/admin/catalog', catalogManagementRouter);
app.use('/api/v1/product-submissions', customerSubmissionsRouter);
app.use('/api/v1/admin/product-submissions', adminSubmissionsRouter);
app.use('/api/v1/api-keys', apiKeysRouter);
app.use('/api/v1/notifications', notificationsRouter);
app.use('/api/v1/checkout', checkoutRouter);
app.use('/api/v1/account', accountRouter);
app.use('/api/v1/payg', paygRouter);
app.use('/api/v1/free-trial', freetrialRouter);
app.use('/api/v1/admin', adminRouter);
app.use('/api/v1/contact', contactRouter);
app.use('/api/v1/customer/insights', customerInsightsRouter);
app.use('/api/v1/reports', reportsRouter);
app.use('/api/v1/playground', playgroundRouter);
app.use('/api/v1/client-db', clientDbRouter);
app.use('/api/v1/cron', cronRouter);

// --- Webhook Routes (raw body required — mounted BEFORE express.json above) ---
app.use('/api/webhooks', webhooksRouter);

// DaaS Integration Layer (Guarded internally by API Key)
app.use('/daas/v1', daasRouter);

// --- Developer portal: sends visitors to this environment's dashboard (DASHBOARD_URL) ---
// Registered before the static files so public/index.html is never served with the
// local placeholder address.
const developerPortal = createDeveloperPortalHandler(path.join(__dirname, 'public', 'index.html'));
app.get(['/', '/index.html', '/developer'], developerPortal);

// --- Serve static assets (CSS, images, etc.) ---
app.use(express.static(path.join(__dirname, 'public')));

// --- Base / Root Endpoint — API Info (production-safe) ---
app.get('/', (req, res) => {
    res.json({
        name: "InventaAPI DaaS Engine",
        status: "online",
        version: "1.0.0",
        message: "API-Based Data-as-a-Service Sales & Inventory Management System is running.",
        endpoints: {
            api_info:        "/api",
            auth:            "/api/v1/auth/login",
            products:        "/api/v1/products",
            daas_catalog:    "/daas/v1/catalog (x-api-key required)"
        }
    });
});


// --- API Info endpoint (for raw JSON consumers) ---
app.get('/api', (req, res) => {
    res.json({
        message: "API-Based Data-as-a-Service Sales & Inventory Management System Engine is online.",
        documentation: "http://localhost:3000/",
        compliance: "Data Privacy Act (DPA) of 2012 Secure Access Enabled",
        version: "1.0.0",
        endpoints: {
            auth: "/api/v1/auth/login",
            products: "/api/v1/products",
            daas_catalog: "/daas/v1/catalog (x-api-key required)"
        }
    });
});

// --- Unknown API paths: JSON 404 instead of Express's HTML page ---
app.use(['/api', '/daas'], notFound);

// --- Global Error Handling Middleware ---
// Malformed or oversized bodies are 400/413 (the caller's mistake); anything else is a
// 500 with the details in the server log only.
app.use(errorHandler());

// Start Server (only when running locally, not on Vercel Serverless)
if (!process.env.VERCEL) {
    app.listen(PORT, () => {
        console.log(`========================================================================`);
        console.log(` SUCCESS: DaaS sales & inventory service running on http://localhost:${PORT}`);
        console.log(` Compliance Level: Data Privacy Act of 2012 / GDPR Standard`);
        console.log(` Architecture: Security-Hardened API-based Data-as-a-Service (DaaS)`);
        console.log(`========================================================================`);
    });
}

export default app;

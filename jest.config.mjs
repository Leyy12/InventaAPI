// Jest runs ONLY the files in tests/jest. The other tests in this repo use
// Node's built-in runner (node --test) and are started with their npm scripts.
export default {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/jest/**/*.test.js'],
  transform: {},
  collectCoverageFrom: [
    'services/product-contract.js',
    'services/api-key-security.js',
    'services/rate-limit-client-ip.js',
    'services/payment-contract.js',
    'functions/entitlement-limits.mjs',
    'functions/request-limit-policy.mjs',
    'scripts/stats/statistics.mjs',
    'middleware/auth.js',
    'services/supabase-auth.js',
    'services/product-submissions.js',
    'services/product-submission-contract.js',
    'services/daas-catalog.js',
    'services/paid-monthly-quota.js',
    'services/api-history.js',
    'functions/subscription-lifecycle.mjs',
  ],
  coverageDirectory: 'test-results/coverage',
};

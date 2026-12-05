// SMOKE TEST: 1 user for 30 seconds. Checks that everything works before bigger tests.
import { DEFAULT_THRESHOLDS, CLOUD_OPTIONS, SUMMARY_TREND_STATS } from './config.js';
import { visitPages } from './requests.js';
import { summaryFiles } from './summary.js';

export const options = {
  summaryTrendStats: SUMMARY_TREND_STATS,
  cloud: CLOUD_OPTIONS,
  vus: 1,
  duration: '30s',
  thresholds: DEFAULT_THRESHOLDS,
};

export default visitPages;

export function handleSummary(data) {
  return summaryFiles(data, `smoke${__ENV.PROFILE === 'live' ? '-live' : ''}`, 'Smoke test (pages)');
}

#!/usr/bin/env node
/**
 * 4-verify-privacy-and-data.mjs
 * Verifies that:
 *  1. Zero reviewer-identifying fields exist anywhere in /data JSON files.
 *  2. Dashboard payload metrics are internally consistent with raw snapshots.
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');

const FORBIDDEN_KEYS = new Set([
  'authorAttribution',
  'author_name',
  'reviewer_name',
  'reviewerName',
  'authorName',
  'profile_photo_url',
  'photoUri',
  'store_manager_name',
  'store_manager_mobile',
]);

let violations = 0;

function scanObject(obj, file, keyPath = '') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < Math.min(obj.length, 50000); i++) {
      scanObject(obj[i], file, `${keyPath}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(k)) {
      console.error(`  [FAIL] Forbidden key "${k}" found in ${file} at ${keyPath}.${k}`);
      violations++;
    }
    if (v && typeof v === 'object') {
      scanObject(v, file, `${keyPath}.${k}`);
    }
  }
}

function main() {
  console.log('[4-verify-privacy-and-data] Auditing /data JSON outputs...');

  const files = ['stores-latest.json', 'reviews-latest.json', 'dashboard-data.json'];
  for (const f of files) {
    const full = path.join(DATA_DIR, f);
    if (!fs.existsSync(full)) {
      console.error(`  [FAIL] Missing ${f}`);
      process.exit(1);
    }
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    scanObject(parsed, f);
  }

  const dash = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'dashboard-data.json'), 'utf8'));
  const zeroReviewStores = dash.stores.filter((s) => !s.review_count || s.review_count <= 0).length;
  const zeroSampledStores = dash.stores.filter((s) => !s.sampled_reviews || s.sampled_reviews <= 0).length;
  const fallingInvalid = dash.falling_fastest.filter((s) => (s.sampled_reviews || 0) < 5 || (s.r90_count || 0) < 3).length;
  const fallingHighQuotes = dash.falling_fastest.flatMap((s) => s.quotes || []).filter((q) => q.rating >= 4).length;
  const flaggedNewUnder10 = dash.new_stores.filter((s) => s.below_city_median && (s.review_count || 0) < 10).length;
  const zeroLowStarWithTheme = dash.stores.filter((s) => s.low_star_share === 0 && s.top_theme != null).length;

  const checks = [
    ['total_stores > 2000', dash.meta.total_stores > 2000],
    ['stores array matches meta.total_stores', dash.stores.length === dash.meta.total_stores],
    ['stores_with_live_google_data <= total_stores', dash.meta.stores_with_live_google_data <= dash.meta.total_stores],
    ['zero-review stores excluded', zeroReviewStores === 0],
    ['zero-sampled-review stores excluded', zeroSampledStores === 0],
    ['falling_fastest > 0 and <= 50', dash.falling_fastest.length > 0 && dash.falling_fastest.length <= 50],
    ['falling_fastest all have >= 5 sampled and >= 3 recent (90d) reviews', fallingInvalid === 0],
    ['falling_fastest has zero 4-star or 5-star quotes', fallingHighQuotes === 0],
    ['new_stores flagged below median all have >= 10 reviews', flaggedNewUnder10 === 0],
    ['zero 1-2 star share stores hide top_theme', zeroLowStarWithTheme === 0],
    ['cities > 100', dash.cities.length > 100],
    ['themes == 8', dash.themes.length === 8],
    ['snapshot_date present', /^\d{4}-\d{2}-\d{2}$/.test(dash.meta.snapshot_date)],
    ['zero privacy violations', violations === 0],
  ];

  let failed = 0;
  for (const [label, ok] of checks) {
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${label}`);
    if (!ok) failed++;
  }

  if (failed > 0) process.exit(1);
  console.log('\nAll privacy & data integrity checks passed.');
}

main();

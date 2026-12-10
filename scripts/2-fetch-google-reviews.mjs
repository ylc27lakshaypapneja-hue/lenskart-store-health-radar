#!/usr/bin/env node
/**
 * 2-fetch-google-reviews.mjs
 * Fetches live Google Maps overall rating, total review count, and sampled public reviews
 * for every Lenskart store in data/stores-latest.json using the Google Places API (New).
 *
 * Privacy: Immediately strips all reviewer-identifying metadata (authorAttribution, names,
 * profile links, photos) upon ingestion. Never stores reviewer names.
 *
 * Saves dated snapshot to /data/snapshots/reviews-YYYY-MM-DD.json and /data/reviews-latest.json.
 * Resumable via checkpoint file in data/snapshots/.checkpoint-reviews-YYYY-MM-DD.json.
 *
 * Usage:
 *   node --env-file=.env scripts/2-fetch-google-reviews.mjs
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });

const API_KEY = (process.env.GOOGLE_PLACES_API_KEY || '').trim().replace(/^["']|["']$/g, '');
if (!API_KEY) {
  console.error('Error: GOOGLE_PLACES_API_KEY is required in .env');
  process.exit(1);
}

const SNAPSHOT_DATE = process.env.SNAPSHOT_DATE || new Date().toISOString().slice(0, 10);
const CONCURRENCY = Number(process.env.GOOGLE_CONCURRENCY || 20);
const FIELD_MASK = 'id,displayName,rating,userRatingCount,reviews';
const SEARCH_FIELD_MASK = 'places.id,places.displayName,places.rating,places.userRatingCount,places.reviews';

function makeReviewHash(storeCode, publishTime, rating, text) {
  const h = crypto.createHash('sha256');
  h.update(`${storeCode}|${publishTime || ''}|${rating ?? ''}|${(text || '').slice(0, 100)}`);
  return h.digest('hex').slice(0, 16);
}

// Strip all reviewer-identifying fields immediately
function sanitizeReview(r, storeCode, placeId) {
  const text = (r.text?.text || r.originalText?.text || '').trim();
  const publishedAt = r.publishTime || null;
  const rating = typeof r.rating === 'number' ? r.rating : null;
  return {
    review_hash: makeReviewHash(storeCode, publishedAt, rating, text),
    store_code: storeCode,
    place_id: placeId,
    rating,
    published_at: publishedAt,
    text,
    language: r.originalText?.languageCode || r.text?.languageCode || null,
  };
}

async function fetchPlaceById(placeId, retries = 3) {
  const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}`;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          'X-Goog-Api-Key': API_KEY,
          'X-Goog-FieldMask': FIELD_MASK,
        },
      });
      if (res.status === 404 || res.status === 400) {
        return { ok: false, status: res.status, notFound: true };
      }
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`HTTP ${res.status}`);
      }
      if (!res.ok) {
        const body = await res.text();
        return { ok: false, status: res.status, error: body.slice(0, 200) };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      if (attempt === retries) return { ok: false, error: err.message };
      await new Promise((r) => setTimeout(r, 500 * attempt * attempt));
    }
  }
  return { ok: false, error: 'exhausted retries' };
}

async function searchPlaceByTextAndCoords(store, retries = 2) {
  const body = {
    textQuery: `Lenskart ${store.name} ${store.city}`,
    maxResultCount: 1,
  };
  if (store.lat != null && store.lng != null) {
    body.locationBias = {
      circle: {
        center: { latitude: store.lat, longitude: store.lng },
        radius: 1500.0,
      },
    };
  }
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': API_KEY,
          'X-Goog-FieldMask': SEARCH_FIELD_MASK,
        },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) return { ok: false, status: res.status };
      const json = await res.json();
      const place = json.places?.[0];
      if (!place) return { ok: false, notFound: true };
      return { ok: true, data: place };
    } catch (err) {
      if (attempt === retries) return { ok: false, error: err.message };
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  return { ok: false, error: 'exhausted retries' };
}

async function main() {
  const storesPath = path.join(DATA_DIR, 'stores-latest.json');
  if (!fs.existsSync(storesPath)) {
    console.error('Error: data/stores-latest.json not found. Run 1-scrape-stores.mjs first.');
    process.exit(1);
  }
  const storesPayload = JSON.parse(fs.readFileSync(storesPath, 'utf8'));
  const stores = storesPayload.stores || [];

  const checkpointPath = path.join(SNAPSHOTS_DIR, `.checkpoint-reviews-${SNAPSHOT_DATE}.json`);
  let resultsByStore = {};
  if (fs.existsSync(checkpointPath)) {
    try {
      resultsByStore = JSON.parse(fs.readFileSync(checkpointPath, 'utf8'));
      console.log(`[2-fetch-google-reviews] Resuming from checkpoint (${Object.keys(resultsByStore).length} stores already fetched).`);
    } catch {
      resultsByStore = {};
    }
  }

  const todo = stores.filter((s) => !resultsByStore[s.store_code]);
  console.log(`[2-fetch-google-reviews] Fetching Google Places data for ${todo.length} / ${stores.length} stores (concurrency=${CONCURRENCY})...`);

  let completed = stores.length - todo.length;
  let fetchedOk = 0;
  let fetchedFallback = 0;
  let failed = 0;
  let idx = 0;
  const startedAt = Date.now();

  function saveCheckpoint() {
    fs.writeFileSync(checkpointPath, JSON.stringify(resultsByStore));
  }

  async function worker() {
    while (idx < todo.length) {
      const store = todo[idx++];
      let res = null;
      let method = 'place_id';

      if (store.place_id) {
        res = await fetchPlaceById(store.place_id);
      }
      if (!res || !res.ok) {
        method = 'text_search';
        res = await searchPlaceByTextAndCoords(store);
      }

      if (res && res.ok && res.data) {
        const d = res.data;
        const resolvedPlaceId = d.id || store.place_id || null;
        const reviews = Array.isArray(d.reviews)
          ? d.reviews.map((r) => sanitizeReview(r, store.store_code, resolvedPlaceId))
          : [];
        resultsByStore[store.store_code] = {
          store_code: store.store_code,
          place_id: resolvedPlaceId,
          google_rating: typeof d.rating === 'number' ? d.rating : null,
          google_review_count: typeof d.userRatingCount === 'number' ? d.userRatingCount : null,
          fetch_method: method,
          fetched_at: new Date().toISOString(),
          reviews,
        };
        if (method === 'place_id') fetchedOk++;
        else fetchedFallback++;
      } else {
        resultsByStore[store.store_code] = {
          store_code: store.store_code,
          place_id: store.place_id || null,
          google_rating: store.locator_rating ?? null,
          google_review_count: store.locator_review_count ?? null,
          fetch_method: 'locator_fallback',
          error: res?.error || (res?.notFound ? 'not_found' : `status_${res?.status || 'unknown'}`),
          fetched_at: new Date().toISOString(),
          reviews: [],
        };
        failed++;
      }

      completed++;
      if (completed % 200 === 0 || completed === stores.length) {
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
        console.log(`  Progress: ${completed}/${stores.length} (${elapsedSec}s) — direct:${fetchedOk}, search:${fetchedFallback}, fallback:${failed}`);
        saveCheckpoint();
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));

  const storeEntries = Object.values(resultsByStore);
  const allReviews = [];
  const seenHashes = new Set();
  for (const entry of storeEntries) {
    for (const r of entry.reviews || []) {
      if (!seenHashes.has(r.review_hash)) {
        seenHashes.add(r.review_hash);
        allReviews.push(r);
      }
    }
  }

  const withGoogleRating = storeEntries.filter((e) => e.fetch_method !== 'locator_fallback' && e.google_rating != null).length;
  const withReviews = storeEntries.filter((e) => (e.reviews?.length || 0) > 0).length;

  const payload = {
    meta: {
      snapshot_date: SNAPSHOT_DATE,
      pulled_at: new Date().toISOString(),
      source: 'Google Places API (New) — places.googleapis.com/v1/places',
      note: 'Google Places API (New) returns up to 5 sampled public reviews per store plus live overall rating and total review count. All reviewer-identifying fields (author names, profile URLs, avatars) are stripped at ingestion.',
      stores_total: storeEntries.length,
      stores_with_live_google_data: withGoogleRating,
      stores_with_sampled_reviews: withReviews,
      total_sampled_reviews: allReviews.length,
    },
    store_summaries: storeEntries.map(({ reviews, ...rest }) => ({
      ...rest,
      sampled_review_count: reviews.length,
    })),
    reviews: allReviews,
  };

  const datedPath = path.join(SNAPSHOTS_DIR, `reviews-${SNAPSHOT_DATE}.json`);
  const latestPath = path.join(DATA_DIR, 'reviews-latest.json');
  fs.writeFileSync(datedPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(latestPath, JSON.stringify(payload, null, 2));

  // Clean up checkpoint after successful final write
  if (fs.existsSync(checkpointPath)) fs.unlinkSync(checkpointPath);

  console.log(`\nDone! Saved Google Places pull for ${storeEntries.length} stores:`);
  console.log(`  - Live Google Places matches: ${withGoogleRating}`);
  console.log(`  - Stores with sampled reviews: ${withReviews}`);
  console.log(`  - Total sampled reviews (anonymized): ${allReviews.length}`);
  console.log(`  - Written to: ${datedPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

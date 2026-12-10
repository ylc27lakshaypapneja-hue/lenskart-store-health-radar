#!/usr/bin/env node
/**
 * 1-scrape-stores.mjs
 * Pulls every active Lenskart store in India from the official Lenskart Store Locator API
 * (backed by lenskart.com/stores) and saves a dated snapshot to /data/snapshots/stores-YYYY-MM-DD.json
 * as well as /data/stores-latest.json.
 *
 * Usage:
 *   node scripts/1-scrape-stores.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });

const SNAPSHOT_DATE = process.env.SNAPSHOT_DATE || new Date().toISOString().slice(0, 10);
const API_URL = 'https://aether.lenskart.com/locator-stores/api/v3/store/list';
const CONCURRENCY = 12;

const HEADERS = {
  'Content-Type': 'application/json',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'application/json',
};

function parseOpeningDate(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length < 6 || /^a$/i.test(s) || /^n\/?a$/i.test(s) || s === '0000-00-00') return null;

  // YYYY-MM-DD or YYYY/MM/DD
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) {
    const [, y, mo, d] = m.map(Number);
    if (y >= 2010 && y <= 2027 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // MM-DD-YYYY or DD-MM-YYYY or MM/DD/YYYY or DD/MM/YYYY
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    let [, a, b, y] = m.map(Number);
    if (y >= 2010 && y <= 2027) {
      let mo, d;
      if (a > 12 && b <= 12) {
        d = a; mo = b;
      } else if (b > 12 && a <= 12) {
        mo = a; d = b;
      } else {
        // Lenskart locator primarily uses MM-DD-YYYY for US-formatted strings like 2-23-2019, 7-21-2015
        mo = a; d = b;
      }
      if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      }
    }
  }

  // DD-Mon-YYYY or Mon DD, YYYY
  const parsed = Date.parse(s);
  if (!Number.isNaN(parsed)) {
    const dt = new Date(parsed);
    const y = dt.getUTCFullYear();
    if (y >= 2010 && y <= 2027) {
      return dt.toISOString().slice(0, 10);
    }
  }
  return null;
}

function normalizeCity(city) {
  if (!city) return 'Unknown';
  const c = city.trim().replace(/\s+/g, ' ');
  const map = {
    'bengaluru': 'Bengaluru',
    'bangalore': 'Bengaluru',
    'bangaluru': 'Bengaluru',
    'benagluru': 'Bengaluru',
    'belgaum': 'Belagavi',
    'belagavi': 'Belagavi',
    'bathinda': 'Bathinda',
    'bhatinda': 'Bathinda',
    'calicut': 'Kozhikode',
    'kozhikode': 'Kozhikode',
    'alleppey': 'Alappuzha',
    'alappuzha': 'Alappuzha',
    'hubli': 'Hubballi',
    'hubballi': 'Hubballi',
    'gulbarga': 'Kalaburagi',
    'kalaburagi': 'Kalaburagi',
    'shimoga': 'Shivamogga',
    'shivamogga': 'Shivamogga',
    'bijapur': 'Vijayapura',
    'vijayapura': 'Vijayapura',
    'osmanabad': 'Dharashiv',
    'dharashiv': 'Dharashiv',
    'madgaon': 'Margao',
    'margoa': 'Margao',
    'margao': 'Margao',
    'anklesvar': 'Ankleshwar',
    'sonepat': 'Sonipat',
    'sonipath': 'Sonipat',
    'davangere': 'Davanagere',
    'malappurram': 'Malappuram',
    'thiruvanthapuram': 'Thiruvananthapuram',
    'trivandrum': 'Thiruvananthapuram',
    'amrawati': 'Amravati',
    'dombivali': 'Dombivli',
    'tiruchirapalli': 'Tiruchirappalli',
    'trichy': 'Tiruchirappalli',
    'mahbubnagar': 'Mahabubnagar',
    'ranga reddy': 'Rangareddy',
    'rangaredddi': 'Rangareddy',
    'hoogly': 'Hooghly',
    'malda town': 'Malda',
    'greater mohali': 'Mohali',
    'sahibzada ajit singh nagar': 'Mohali',
    'new delhi': 'Delhi',
    'delhi': 'Delhi',
    'gurugram': 'Gurugram',
    'gurgaon': 'Gurugram',
    'mumbai': 'Mumbai',
    'navi mumbai': 'Navi Mumbai',
    'thane': 'Thane',
    'hyderabad': 'Hyderabad',
    'secunderabad': 'Hyderabad',
    'chennai': 'Chennai',
    'kolkata': 'Kolkata',
    'calcutta': 'Kolkata',
    'pune': 'Pune',
    'ahmedabad': 'Ahmedabad',
    'jaipur': 'Jaipur',
    'lucknow': 'Lucknow',
    'chandigarh': 'Chandigarh',
    'noida': 'Noida',
    'greater noida': 'Greater Noida',
    'ghaziabad': 'Ghaziabad',
    'faridabad': 'Faridabad',
    'kochi': 'Kochi',
    'cochin': 'Kochi',
    'thiruvananthapuram': 'Thiruvananthapuram',
    'visakhapatnam': 'Visakhapatnam',
    'vizag': 'Visakhapatnam',
    'vadodara': 'Vadodara',
    'baroda': 'Vadodara',
    'mysuru': 'Mysuru',
    'mysore': 'Mysuru',
    'mangaluru': 'Mangaluru',
    'mangalore': 'Mangaluru',
    'prayagraj': 'Prayagraj',
    'allahabad': 'Prayagraj',
    'chhatrapati sambhajinagar': 'Aurangabad',
    'aurangabad': 'Aurangabad',
    'indore': 'Indore',
    'bhopal': 'Bhopal',
    'surat': 'Surat',
    'nagpur': 'Nagpur',
    'patna': 'Patna',
    'coimbatore': 'Coimbatore',
    'bhubaneswar': 'Bhubaneswar',
    'guwahati': 'Guwahati',
    'dehradun': 'Dehradun',
  };
  const key = c.toLowerCase();
  if (map[key]) return map[key];
  return c.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function normalizeState(state) {
  if (!state) return 'Unknown';
  const s = state.trim().replace(/\s+/g, ' ');
  const map = {
    'delhi': 'Delhi',
    'new delhi': 'Delhi',
    'nct of delhi': 'Delhi',
    'maharashtra': 'Maharashtra',
    'karnataka': 'Karnataka',
    'tamil nadu': 'Tamil Nadu',
    'tamilnadu': 'Tamil Nadu',
    'chennai': 'Tamil Nadu',
    'telangana': 'Telangana',
    'andhra pradesh': 'Andhra Pradesh',
    'uttar pradesh': 'Uttar Pradesh',
    'west bengal': 'West Bengal',
    'gujarat': 'Gujarat',
    'rajasthan': 'Rajasthan',
    'kerala': 'Kerala',
    'haryana': 'Haryana',
    'punjab': 'Punjab',
    'madhya pradesh': 'Madhya Pradesh',
    'bihar': 'Bihar',
    'odisha': 'Odisha',
    'orissa': 'Odisha',
    'jharkhand': 'Jharkhand',
    'assam': 'Assam',
    'chhattisgarh': 'Chhattisgarh',
    'uttarakhand': 'Uttarakhand',
    'himachal pradesh': 'Himachal Pradesh',
    'jammu and kashmir': 'Jammu & Kashmir',
    'jammu & kashmir': 'Jammu & Kashmir',
    'goa': 'Goa',
    'chandigarh': 'Chandigarh',
    'puducherry': 'Puducherry',
    'pondicherry': 'Puducherry',
    'tripura': 'Tripura',
    'meghalaya': 'Meghalaya',
    'manipur': 'Manipur',
    'nagaland': 'Nagaland',
    'arunachal pradesh': 'Arunachal Pradesh',
    'mizoram': 'Mizoram',
    'sikkim': 'Sikkim',
    'dadra and nagar haveli': 'Dadra & Nagar Haveli and Daman & Diu',
    'daman and diu': 'Dadra & Nagar Haveli and Daman & Diu',
  };
  const key = s.toLowerCase();
  if (map[key]) return map[key];
  return s.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

async function fetchPage(keyword, page, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(API_URL, {
        method: 'POST',
        headers: HEADERS,
        body: JSON.stringify({ keyword, page }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.status !== 200 || !json.data) {
        throw new Error(`API status ${json.status}: ${json.message || 'unknown'}`);
      }
      return json.data;
    } catch (err) {
      if (attempt === retries) {
        console.warn(`  [warn] Failed keyword="${keyword}" page=${page}: ${err.message}`);
        return null;
      }
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  return null;
}

async function fetchAllForKeyword(keyword) {
  const first = await fetchPage(keyword, 1);
  if (!first || !Array.isArray(first.data)) return [];
  const lastPage = Number(first.last_page || 1);
  const rows = [...first.data];

  if (lastPage > 1) {
    const pages = [];
    for (let p = 2; p <= lastPage; p++) pages.push(p);

    let idx = 0;
    async function worker() {
      while (idx < pages.length) {
        const p = pages[idx++];
        const res = await fetchPage(keyword, p);
        if (res && Array.isArray(res.data)) {
          rows.push(...res.data);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pages.length) }, () => worker()));
  }
  return rows;
}

function sanitizeStore(s) {
  const lat = Number.parseFloat(s.latitude);
  const lng = Number.parseFloat(s.longitude);
  const locRating = s.ratingAndReviewCount?.averageRating != null
    ? Number.parseFloat(s.ratingAndReviewCount.averageRating)
    : null;
  const locReviews = s.ratingAndReviewCount?.totalReviews != null
    ? Number.parseInt(s.ratingAndReviewCount.totalReviews, 10)
    : null;

  return {
    id: s.id ?? null,
    store_code: String(s.lk_store_id || `ID-${s.id}`).trim().toUpperCase(),
    name: (s.alt_store_name_catch || s.address_locality || s.lk_store_id || 'Lenskart Store').trim(),
    brand: s.brand_lk_jj || 'Lenskart',
    status: s.status || 'Active',
    store_type: s.store_type_labels || null,
    location_type: s.location_type_labels || null,
    address: (s.address_full || '').trim(),
    locality: (s.address_locality || '').trim() || null,
    city: normalizeCity(s.address_city),
    state: normalizeState(s.address_state),
    pincode: s.address_pin_code ? String(s.address_pin_code).trim() : null,
    country: s.address_country || 'India',
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    opening_date: parseOpeningDate(s.store_opening_date),
    opening_date_raw: s.store_opening_date && s.store_opening_date !== 'a' ? String(s.store_opening_date).trim() : null,
    place_id: s.place_id ? String(s.place_id).trim() : null,
    google_maps_url: s.google_maps_url || null,
    locator_rating: Number.isFinite(locRating) ? locRating : null,
    locator_review_count: Number.isFinite(locReviews) ? locReviews : null,
    slug: s.slug || null,
  };
}

async function main() {
  console.log(`[1-scrape-stores] Pulling Lenskart India stores (snapshot ${SNAPSHOT_DATE})...`);

  // Fetch state list from lenskart.com/stores __NEXT_DATA__ as secondary coverage
  let stateNames = [];
  try {
    const html = await (await fetch('https://www.lenskart.com/stores', { headers: { 'User-Agent': HEADERS['User-Agent'] } })).text();
    const m = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
    if (m) {
      const statesData = JSON.parse(m[1])?.props?.pageProps?.props?.states?.data || [];
      stateNames = statesData.map((s) => s.name).filter(Boolean);
    }
  } catch (err) {
    console.warn('  [warn] Could not read state list from /stores:', err.message);
  }

  console.log('  Querying keyword="India" across all pages...');
  const indiaRaw = await fetchAllForKeyword('India');
  console.log(`  Got ${indiaRaw.length} records from keyword="India".`);

  // Deduplicate by lk_store_id (fallback to numeric id)
  const byKey = new Map();
  for (const row of indiaRaw) {
    const key = row.lk_store_id || String(row.id);
    if (!byKey.has(key)) byKey.set(key, row);
  }

  // Also sweep any state names that might have stores missing "India" in searchable text
  if (stateNames.length > 0) {
    console.log(`  Cross-checking ${stateNames.length} states for completeness...`);
    let added = 0;
    for (const st of stateNames) {
      const first = await fetchPage(st, 1);
      if (!first || !Array.isArray(first.data)) continue;
      for (const row of first.data) {
        const key = row.lk_store_id || String(row.id);
        if (!byKey.has(key)) {
          byKey.set(key, row);
          added++;
        }
      }
    }
    console.log(`  Added ${added} additional records from state cross-check.`);
  }

  const allSanitized = [];
  let skippedInactive = 0;
  let skippedNonIndia = 0;
  let skippedNonLenskart = 0;

  for (const raw of byKey.values()) {
    const country = (raw.address_country || 'India').toLowerCase();
    if (country && !country.includes('india')) {
      skippedNonIndia++;
      continue;
    }
    if (raw.status && raw.status.toLowerCase() !== 'active') {
      skippedInactive++;
      continue;
    }
    // Keep Lenskart stores (note: John Jacobs / Owndays may appear; check brand)
    const brand = (raw.brand_lk_jj || 'Lenskart').toLowerCase();
    if (brand.includes('owndays')) {
      skippedNonLenskart++;
      continue;
    }
    allSanitized.push(sanitizeStore(raw));
  }

  // Deduplicate by place_id if two store codes point to exact same place_id? Keep store_code unique, track place_id duplicates
  allSanitized.sort((a, b) => a.state.localeCompare(b.state) || a.city.localeCompare(b.city) || a.name.localeCompare(b.name));

  const withPlaceId = allSanitized.filter((s) => s.place_id).length;
  const withOpeningDate = allSanitized.filter((s) => s.opening_date).length;
  const withCoords = allSanitized.filter((s) => s.lat != null && s.lng != null).length;
  const uniqueCities = new Set(allSanitized.map((s) => s.city)).size;
  const uniqueStates = new Set(allSanitized.map((s) => s.state)).size;

  const payload = {
    meta: {
      snapshot_date: SNAPSHOT_DATE,
      pulled_at: new Date().toISOString(),
      source: 'https://www.lenskart.com/stores (aether.lenskart.com/locator-stores/api/v3/store/list)',
      total_active_india_stores: allSanitized.length,
      with_place_id: withPlaceId,
      with_opening_date: withOpeningDate,
      with_coords: withCoords,
      unique_cities: uniqueCities,
      unique_states: uniqueStates,
      skipped_inactive: skippedInactive,
      skipped_non_india: skippedNonIndia,
      skipped_other_brand: skippedNonLenskart,
    },
    stores: allSanitized,
  };

  const datedPath = path.join(SNAPSHOTS_DIR, `stores-${SNAPSHOT_DATE}.json`);
  const latestPath = path.join(DATA_DIR, 'stores-latest.json');
  fs.writeFileSync(datedPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(latestPath, JSON.stringify(payload, null, 2));

  console.log(`\nDone! Saved ${allSanitized.length} active Lenskart India stores:`);
  console.log(`  - With Google Place ID: ${withPlaceId} (${((withPlaceId / allSanitized.length) * 100).toFixed(1)}%)`);
  console.log(`  - With opening date:    ${withOpeningDate} (${((withOpeningDate / allSanitized.length) * 100).toFixed(1)}%)`);
  console.log(`  - With coordinates:     ${withCoords}`);
  console.log(`  - Cities: ${uniqueCities}, States/UTs: ${uniqueStates}`);
  console.log(`  - Written to: ${datedPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

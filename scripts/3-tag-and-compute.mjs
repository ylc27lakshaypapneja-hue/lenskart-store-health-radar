#!/usr/bin/env node
/**
 * 3-tag-and-compute.mjs
 * 1. Tags sampled reviews across 8 complaint themes using deterministic keywords first,
 *    followed by a batched Gemini LLM classification pass (if GEMINI_API_KEY is set).
 * 2. Computes per-store, per-city, monthly, "Falling fastest" (top 50), and "New stores"
 *    (last 18 months vs city median) metrics.
 * 3. Writes dated computed snapshot to /data/snapshots/dashboard-YYYY-MM-DD.json
 *    and active payload to /data/dashboard-data.json.
 *
 * Usage:
 *   node --env-file=.env scripts/3-tag-and-compute.mjs
 */

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(ROOT, 'data');
const SNAPSHOTS_DIR = path.join(DATA_DIR, 'snapshots');
fs.mkdirSync(SNAPSHOTS_DIR, { recursive: true });

const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim().replace(/^["']|["']$/g, '');
const GEMINI_MODEL = (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim();
const SNAPSHOT_DATE = process.env.SNAPSHOT_DATE || new Date().toISOString().slice(0, 10);
const FALLING_MIN_SAMPLED_REVIEWS = 5;
const FALLING_MIN_RECENT_90D_REVIEWS = 3;
const NEW_STORE_MIN_REVIEWS_TO_FLAG = 10;

const CITY_ALIASES = {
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
  'secunderabad': 'Hyderabad',
  'calcutta': 'Kolkata',
  'cochin': 'Kochi',
  'vizag': 'Visakhapatnam',
  'baroda': 'Vadodara',
  'mysore': 'Mysuru',
  'mangalore': 'Mangaluru',
  'allahabad': 'Prayagraj',
  'gurgaon': 'Gurugram',
};

function cleanCity(city) {
  if (!city) return 'Unknown';
  const trimmed = String(city).trim().replace(/\s+/g, ' ');
  return CITY_ALIASES[trimmed.toLowerCase()] || trimmed;
}

function extractCid(mapsUrl) {
  if (!mapsUrl) return null;
  const m = String(mapsUrl).match(/[?&]cid=(\d+)/i);
  return m ? m[1] : null;
}

function normalizeNameForOverlap(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(lenskart|flagship|store|at|the|in|near|road|rd|nagar)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function namesOverlap(a, b) {
  const la = String(a || '').toLowerCase().trim();
  const lb = String(b || '').toLowerCase().trim();
  if (!la || !lb) return false;
  if (la === lb || la.includes(lb) || lb.includes(la)) return true;
  const na = normalizeNameForOverlap(a);
  const nb = normalizeNameForOverlap(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  const ta = new Set(na.split(' ').filter((w) => w.length >= 2));
  const tb = new Set(nb.split(' ').filter((w) => w.length >= 2));
  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared++;
  return shared > 0 && shared >= Math.min(ta.size, tb.size);
}

function pickPreferredStore(a, b) {
  // Always keep the row with the Maps link first, then higher review_count, then more sampled reviews
  const aMaps = a.google_maps_url ? 1 : 0;
  const bMaps = b.google_maps_url ? 1 : 0;
  if (aMaps !== bMaps) return aMaps > bMaps ? a : b;
  if ((a._review_count_preview || 0) !== (b._review_count_preview || 0)) {
    return (a._review_count_preview || 0) > (b._review_count_preview || 0) ? a : b;
  }
  if ((a._sampled_count_preview || 0) !== (b._sampled_count_preview || 0)) {
    return (a._sampled_count_preview || 0) > (b._sampled_count_preview || 0) ? a : b;
  }
  return a;
}

function cleanStoreCode(code) {
  return String(code || '').trim().toUpperCase();
}

const THEMES = [
  {
    id: 'wrong_power',
    label: 'Wrong power',
    patterns: [
      /\bwrong\s+(power|prescription|number|lens|glasses|specs)\b/i,
      /\bpower\s+(is|was)\s+(wrong|incorrect|not\s+right|high|low|mismatch)/i,
      /\b(incorrect|inaccurate|faulty)\s+(power|prescription|eye\s*test|checkup)\b/i,
      /\b(blurry|blurred|headache|eye\s*strain|dizzy|dizziness|cannot\s+see|can't\s+see)\b/i,
      /\b(optometrist|eye\s*test|eye\s*check)\b.{0,40}\b(wrong|bad|poor|inaccurate|mistake|error|inexperienced)\b/i,
      /\b(wrong|mistake|error)\b.{0,30}\b(eye\s*test|prescription|power|cylinder|axis|bifocal|progressive)\b/i,
    ],
  },
  {
    id: 'delivery_delay',
    label: 'Delivery delay',
    patterns: [
      /\b(deliver(y|ed)?|dispatch(ed)?|ready)\b.{0,35}\b(delay(ed)?|late|pending|not\s+received|still\s+waiting|days|weeks|never\s+arrived)\b/i,
      /\b(delay(ed)?|late)\b.{0,25}\b(deliver(y|ed)?|order|specs|glasses|frame|lens|pickup)\b/i,
      /\b(promised|committed|told\s+me)\b.{0,35}\b(days|date|time)\b.{0,35}\b(not\s+ready|delay|late|still\s+not)\b/i,
      /\b(haven't|have\s+not|not)\s+(received|got|delivered)\b.{0,30}\b(order|glasses|specs|frame|lens)\b/i,
    ],
  },
  {
    id: 'staff_behaviour',
    label: 'Staff behaviour',
    patterns: [
      /\b(rude|arrogant|impolite|disrespectful|unprofessional|misbehav|hostile|attitude|behaviour|behavior)\b/i,
      /\b(staff|employee|manager|salesman|executive|representative)\b.{0,35}\b(rude|bad|worst|unhelpful|pathetic|arrogant|ignoring|ignored|careless|untrained)\b/i,
      /\b(no\s+one|nobody)\s+(attended|helped|bothered|cares)\b/i,
      /\b(worst|horrible|terrible|pathetic)\s+(staff|service|experience|behaviour|behavior)\b/i,
    ],
  },
  {
    id: 'refund_warranty',
    label: 'Refund / warranty refusal',
    patterns: [
      /\b(refund|warranty|guarantee|return|exchange|replacement)\b.{0,35}\b(refus|deni|reject|not\s+given|no\s+refund|didn't|did\s+not|won't|issue|problem|hassle|claim)\b/i,
      /\b(no\s+refund|refused\s+to\s+(refund|replace|exchange|return)|not\s+covered\s+under\s+warranty|warranty\s+is\s+a\s+(scam|joke|fake))\b/i,
      /\bmoney\s+back\b/i,
    ],
  },
  {
    id: 'frame_lens_quality',
    label: 'Frame / lens quality',
    patterns: [
      /\b(frame|lens|lenses|glasses|specs|sunglasses|coating|hinge|nose\s*pad|screw|temple)\b.{0,35}\b(broke|broken|scratch|scratched|crack|cracked|peel|peeling|cheap|poor\s+quality|low\s+quality|defect|defective|damaged|fragile|loose|faded)\b/i,
      /\b(poor|bad|worst|cheap|pathetic|terrible|inferior|substandard)\s+(quality|frame|lens|material|coating)\b/i,
      /\b(within\s+(a\s+)?(week|month|days))\b.{0,30}\b(broke|broken|scratch|peel|damaged|loose)\b/i,
    ],
  },
  {
    id: 'price',
    label: 'Price',
    patterns: [
      /\b(overpriced|expensive|costly|too\s+pricey|high\s+price|not\s+worth\s+the\s+(price|money))\b/i,
      /\b(hidden\s+charge|extra\s+charge|overcharg|billing\s+(issue|error|scam)|forced\s+(to\s+buy|upgrade|gold\s+membership))\b/i,
      /\b(upsell|pushing\s+expensive|only\s+show(ed|ing)?\s+expensive|gold\s+membership\s+scam)\b/i,
      /\b(cheaper\s+online|price\s+difference|higher\s+than\s+(app|online))\b/i,
    ],
  },
  {
    id: 'wait_time',
    label: 'Wait time',
    patterns: [
      /\b(wait(ing|ed)?\s+(for\s+)?(\d+\s*(min|mins|minutes|hr|hrs|hour|hours)|too\s+long|long\s+time|a\s+long|forever))\b/i,
      /\b(long\s+wait|huge\s+wait|too\s+much\s+wait|slow\s+service|very\s+slow|took\s+\d+\s*(min|minutes|hours))\b/i,
      /\b(waste(d)?\s+(my\s+)?time|kept\s+waiting|made\s+me\s+wait|queue|understaffed)\b/i,
    ],
  },
  {
    id: 'missed_home_eye_test',
    label: 'Missed home eye test',
    patterns: [
      /\bhome\s+(eye\s*)?(test|checkup|check-up|visit|try\s*on|trial|appointment)\b/i,
      /\b(technician|optometrist)\s+(didn't|did\s+not|never)\s+(come|show\s+up|arrive|visit)\b/i,
    ],
  },
];

const THEME_BY_ID = new Map(THEMES.map((t) => [t.id, t]));
const VALID_THEME_IDS = new Set(THEMES.map((t) => t.id));

function keywordTag(text) {
  if (!text || text.length < 4) return [];
  const hits = [];
  for (const theme of THEMES) {
    if (theme.patterns.some((re) => re.test(text))) {
      hits.push(theme.id);
    }
  }
  return hits;
}

async function classifyBatchWithGemini(batch) {
  const prompt = [
    'You are classifying customer complaints in Google Maps reviews of Lenskart eyewear stores in India.',
    'Assign 0 to 3 theme IDs from ONLY this exact list:',
    '- wrong_power (incorrect prescription, eye test error, blurry vision, headache from lenses)',
    '- delivery_delay (late/delayed delivery or pickup, missed promised ready date)',
    '- staff_behaviour (rude, unhelpful, arrogant, or unprofessional staff/manager)',
    '- refund_warranty (refund, return, exchange, or warranty claim refused/hassle)',
    '- frame_lens_quality (broken frame, scratches, peeling coating, defective/cheap lens or frame)',
    '- price (overpriced, hidden charges, forced gold membership/upsell, higher price than app)',
    '- wait_time (long waiting time, slow billing/service, kept waiting in store)',
    '- missed_home_eye_test (home eye test/visit missed, cancelled, or poor)',
    '',
    'Return ONLY a valid JSON object mapping each review_hash to an array of matching theme IDs (or [] if praise/unrelated).',
    'Reviews:',
    JSON.stringify(batch.map((r) => ({ id: r.review_hash, stars: r.rating, text: r.text.slice(0, 420) }))),
  ].join('\n');

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(25000),
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json',
          },
        }),
      });
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) return null;
      const json = await res.json();
      const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const parsed = JSON.parse(rawText);
      return parsed;
    } catch (err) {
      if (attempt === 3) {
        console.warn(`  [warn] Gemini batch failed: ${err.message}`);
        return null;
      }
      await new Promise((r) => setTimeout(r, 800 * attempt));
    }
  }
  return null;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(val, decimals = 2) {
  if (val == null || Number.isNaN(val)) return null;
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function daysBetween(isoA, isoB) {
  const a = Date.parse(isoA);
  const b = Date.parse(isoB);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return (b - a) / (1000 * 60 * 60 * 24);
}

function computeHealthScore({ rating, delta90, lowStarShare, reviewCount }) {
  // 1. Overall rating (0..40 pts): maps 3.0 -> 0, 5.0 -> 40
  const r = rating ?? 4.0;
  const ratingPts = Math.max(0, Math.min(40, ((r - 3.0) / 2.0) * 40));

  // 2. 90-day trend (0..25 pts): 0.0 delta = 18 pts, -2.5 delta = 0 pts, +0.7 delta = 25 pts
  let trendPts = 18;
  if (delta90 != null) {
    if (delta90 >= 0) {
      trendPts = Math.min(25, 18 + delta90 * 10);
    } else {
      trendPts = Math.max(0, 18 + delta90 * 7.2);
    }
  }

  // 3. Low-star share in sample (0..25 pts): 0% -> 25 pts, 100% -> 0 pts
  const lowShare = lowStarShare ?? 0;
  const lowStarPts = Math.max(0, Math.min(25, (1 - lowShare) * 25));

  // 4. Review volume confidence (0..10 pts): log10(count + 1) / 3.2 * 10
  const volPts = Math.max(0, Math.min(10, (Math.log10((reviewCount || 0) + 1) / 3.2) * 10));

  return round(Math.max(0, Math.min(100, ratingPts + trendPts + lowStarPts + volPts)), 1);
}

async function main() {
  const storesPath = path.join(DATA_DIR, 'stores-latest.json');
  const reviewsPath = path.join(DATA_DIR, 'reviews-latest.json');
  if (!fs.existsSync(storesPath) || !fs.existsSync(reviewsPath)) {
    console.error('Error: Run 1-scrape-stores.mjs and 2-fetch-google-reviews.mjs first.');
    process.exit(1);
  }

  const storesPayload = JSON.parse(fs.readFileSync(storesPath, 'utf8'));
  const reviewsPayload = JSON.parse(fs.readFileSync(reviewsPath, 'utf8'));
  const rawStores = storesPayload.stores || [];
  const storeSummaryByCode = new Map();
  for (const s of reviewsPayload.store_summaries || []) {
    storeSummaryByCode.set(cleanStoreCode(s.store_code), s);
  }
  const reviews = (reviewsPayload.reviews || []).map((r) => ({
    ...r,
    store_code: cleanStoreCode(r.store_code),
  }));

  // Pre-count sampled reviews per store_code so we can exclude zero-sampled-review stores before medians & scoring
  const rawReviewsByCode = new Map();
  for (const r of reviews) {
    if (r.rating == null) continue;
    if (!rawReviewsByCode.has(r.store_code)) rawReviewsByCode.set(r.store_code, []);
    rawReviewsByCode.get(r.store_code).push(r);
  }

  // Data Cleaning:
  // 1. Normalize store codes & city spellings
  // 2. Deduplicate by store_code, Google cid, resolved place_id, name+lat/lng, and identical review_count + overlapping name/city
  //    (always keeping the row with the Maps link first)
  // 3. Exclude stores with 0 total reviews OR 0 sampled reviews from table, health scoring, and city medians
  const cleanedRaw = rawStores.map((s) => {
    const code = cleanStoreCode(s.store_code);
    const summary = storeSummaryByCode.get(code);
    const revCount = summary?.google_review_count ?? s.locator_review_count ?? 0;
    const sampledCount = (rawReviewsByCode.get(code) || []).length;
    return {
      ...s,
      store_code: code,
      name: String(s.name || '').trim().replace(/\s+/g, ' '),
      city: cleanCity(s.city),
      _cid: extractCid(s.google_maps_url),
      _resolved_place_id: summary?.place_id || s.place_id || null,
      _fetch_method: summary?.fetch_method || 'locator_fallback',
      _review_count_preview: revCount,
      _sampled_count_preview: sampledCount,
    };
  });

  // Pass A: dedupe by normalized store_code
  const byCode = new Map();
  let deduplicatedCount = 0;
  for (const s of cleanedRaw) {
    if (byCode.has(s.store_code)) {
      deduplicatedCount++;
      byCode.set(s.store_code, pickPreferredStore(byCode.get(s.store_code), s));
    } else {
      byCode.set(s.store_code, s);
    }
  }

  // Pass B: dedupe by Google cid
  const byCid = new Map();
  const afterCid = [];
  for (const s of byCode.values()) {
    if (s._cid) {
      if (byCid.has(s._cid)) {
        deduplicatedCount++;
        byCid.set(s._cid, pickPreferredStore(byCid.get(s._cid), s));
      } else {
        byCid.set(s._cid, s);
      }
    } else {
      afterCid.push(s);
    }
  }
  const stageB = [...byCid.values(), ...afterCid];

  // Pass C: dedupe by resolved place_id
  const byPlace = new Map();
  const afterPlace = [];
  for (const s of stageB) {
    if (s._resolved_place_id) {
      if (byPlace.has(s._resolved_place_id)) {
        deduplicatedCount++;
        byPlace.set(s._resolved_place_id, pickPreferredStore(byPlace.get(s._resolved_place_id), s));
      } else {
        byPlace.set(s._resolved_place_id, s);
      }
    } else {
      afterPlace.push(s);
    }
  }
  const stageC = [...byPlace.values(), ...afterPlace];

  // Pass D: dedupe by name + lat/lng (4dp)
  const byLoc = new Map();
  for (const s of stageC) {
    const locKey = `${s.name.toLowerCase()}|${s.lat != null ? s.lat.toFixed(4) : 'na'}|${s.lng != null ? s.lng.toFixed(4) : 'na'}`;
    if (byLoc.has(locKey)) {
      deduplicatedCount++;
      byLoc.set(locKey, pickPreferredStore(byLoc.get(locKey), s));
    } else {
      byLoc.set(locKey, s);
    }
  }
  const stageD = [...byLoc.values()];

  // Pass E: dedupe by identical review_count (> 0) + overlapping name in the same city
  // (catches pairs on different cids such as Dwarka Mor, Ankleshwar, and RR Nagar vs Flagship Store at RR Nagar)
  const keptStageE = [];
  for (const s of stageD) {
    let matchedIdx = -1;
    if (s._review_count_preview > 0) {
      for (let i = 0; i < keptStageE.length; i++) {
        const k = keptStageE[i];
        if (k._review_count_preview === s._review_count_preview && k.city === s.city && namesOverlap(k.name, s.name)) {
          matchedIdx = i;
          break;
        }
      }
    }
    if (matchedIdx >= 0) {
      deduplicatedCount++;
      keptStageE[matchedIdx] = pickPreferredStore(keptStageE[matchedIdx], s);
    } else {
      keptStageE.push(s);
    }
  }

  let excludedZeroReviews = 0;
  let excludedZeroSampled = 0;
  const stores = [];
  for (const s of keptStageE) {
    if (!s._review_count_preview || s._review_count_preview <= 0) {
      excludedZeroReviews++;
      continue;
    }
    if (!s._sampled_count_preview || s._sampled_count_preview <= 0) {
      excludedZeroSampled++;
      continue;
    }
    stores.push(s);
  }
  console.log(`[3-tag-and-compute] Cleaned store universe: ${rawStores.length} raw -> -${deduplicatedCount} duplicates -> -${excludedZeroReviews} zero-review -> -${excludedZeroSampled} zero-sampled = ${stores.length} active scored stores.`);

  const refDateIso = `${SNAPSHOT_DATE}T23:59:59Z`;

  // Filter to last 24 months for monthly series & tagging analysis (also keep all reviews for store baseline)
  console.log(`[3-tag-and-compute] Tagging ${reviews.length} anonymized sampled reviews...`);

  // Pass 1: Keyword tagging on all reviews with text
  let keywordMatchedCount = 0;
  for (const r of reviews) {
    r.keyword_themes = keywordTag(r.text);
    r.themes = [...r.keyword_themes];
    r.tag_source = r.keyword_themes.length > 0 ? 'keyword' : 'none';
    if (r.keyword_themes.length > 0) keywordMatchedCount++;
  }
  console.log(`  Pass 1 (Keywords): matched ${keywordMatchedCount} reviews.`);

  // Pass 2: LLM classification pass on ambiguous 1-3 star reviews with text (>= 20 chars) where keywords found 0 tags
  // Uses local cache data/llm-tags-cache.json so rebuilds do not re-bill or re-wait on already-classified reviews.
  const llmCachePath = path.join(DATA_DIR, 'llm-tags-cache.json');
  let llmCache = {};
  if (fs.existsSync(llmCachePath)) {
    try {
      llmCache = JSON.parse(fs.readFileSync(llmCachePath, 'utf8'));
    } catch {
      llmCache = {};
    }
  }

  const untaggedLow = reviews.filter((r) => r.rating != null && r.rating <= 3 && r.text && r.text.length >= 20 && r.keyword_themes.length === 0);
  let llmProcessed = 0;
  let llmAddedOrRefined = 0;

  // Apply cached LLM tags first
  const remainingForLlm = [];
  for (const r of untaggedLow) {
    if (Array.isArray(llmCache[r.review_hash])) {
      const validTags = llmCache[r.review_hash].filter((t) => VALID_THEME_IDS.has(t));
      r.llm_themes = validTags;
      r.themes = [...new Set([...r.keyword_themes, ...validTags])];
      if (validTags.length > 0) llmAddedOrRefined++;
      r.tag_source = validTags.length > 0 ? 'llm' : 'none';
      llmProcessed++;
    } else {
      remainingForLlm.push(r);
    }
  }

  const llmCandidates = remainingForLlm.slice(0, Number(process.env.LLM_MAX_REVIEWS || 900));

  if (GEMINI_API_KEY && llmCandidates.length > 0) {
    console.log(`  Pass 2 (Gemini ${GEMINI_MODEL}): classifying ${llmCandidates.length} uncached untagged 1-3★ text reviews (${llmProcessed} from cache)...`);
    const BATCH_SIZE = 75;
    const batches = [];
    for (let i = 0; i < llmCandidates.length; i += BATCH_SIZE) {
      batches.push(llmCandidates.slice(i, i + BATCH_SIZE));
    }

    const reviewByHash = new Map(llmCandidates.map((r) => [r.review_hash, r]));
    let consecutiveFailures = 0;

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];
      const result = await classifyBatchWithGemini(batch);
      if (result && typeof result === 'object') {
        consecutiveFailures = 0;
        let batchHits = 0;
        for (const [hash, tags] of Object.entries(result)) {
          const r = reviewByHash.get(hash);
          if (!r || !Array.isArray(tags)) continue;
          const validTags = tags.filter((t) => VALID_THEME_IDS.has(t));
          llmCache[hash] = validTags;
          const merged = [...new Set([...r.keyword_themes, ...validTags])];
          if (validTags.length > 0) { llmAddedOrRefined++; batchHits++; }
          r.llm_themes = validTags;
          r.themes = merged;
          r.tag_source = r.keyword_themes.length > 0 && validTags.length > 0
            ? 'keyword+llm'
            : validTags.length > 0
              ? 'llm'
              : r.keyword_themes.length > 0
                ? 'keyword'
                : 'none';
          llmProcessed++;
        }
        console.log(`    Batch ${i + 1}/${batches.length}: +${batchHits} tagged (${llmProcessed} total)`);
      } else {
        consecutiveFailures++;
        console.log(`    Batch ${i + 1}/${batches.length}: failed (${consecutiveFailures} consecutive)`);
        if (consecutiveFailures >= 2) {
          console.log('  [info] Gemini rate limit reached; continuing with completed LLM tags + deterministic keyword tags.');
          break;
        }
      }
      if (i + 1 < batches.length) {
        await new Promise((r) => setTimeout(r, 2500));
      }
    }
    fs.writeFileSync(llmCachePath, JSON.stringify(llmCache));
    console.log(`  Pass 2 complete: ${llmProcessed} reviews processed by LLM, ${llmAddedOrRefined} received LLM theme tags.`);
  } else {
    console.log(`  Pass 2 complete (${llmProcessed} from cache, ${llmAddedOrRefined} tagged).`);
  }

  // Group reviews by store_code
  const reviewsByStore = new Map();
  for (const r of reviews) {
    if (!reviewsByStore.has(r.store_code)) reviewsByStore.set(r.store_code, []);
    reviewsByStore.get(r.store_code).push(r);
  }

  // Monthly 1-2 star share (last 24 months) — drop partial current month (snapshot month if day < 28)
  const snapshotYm = SNAPSHOT_DATE.slice(0, 7);
  const snapshotDay = Number(SNAPSHOT_DATE.slice(8, 10));
  const droppedPartialMonth = snapshotDay < 28 ? snapshotYm : null;

  const monthlyBuckets = new Map();
  const cutoff24mDays = 730;
  for (const r of reviews) {
    if (!r.published_at || r.rating == null) continue;
    const ageDays = daysBetween(r.published_at, refDateIso);
    if (ageDays == null || ageDays < -2 || ageDays > cutoff24mDays) continue;
    const ym = r.published_at.slice(0, 7); // YYYY-MM
    if (droppedPartialMonth && ym === droppedPartialMonth) continue;
    if (!monthlyBuckets.has(ym)) {
      monthlyBuckets.set(ym, { month: ym, total: 0, low_star: 0, rating_sum: 0 });
    }
    const b = monthlyBuckets.get(ym);
    b.total++;
    b.rating_sum += r.rating;
    if (r.rating <= 2) b.low_star++;
  }
  const monthlySeries = [...monthlyBuckets.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((b) => ({
      month: b.month,
      total: b.total,
      low_star: b.low_star,
      low_star_share: b.total > 0 ? round((b.low_star / b.total) * 100, 1) : 0,
      avg_rating: b.total > 0 ? round(b.rating_sum / b.total, 2) : null,
    }));

  // Global theme counts (across 1-3 star reviews)
  const globalThemeCounts = Object.fromEntries(THEMES.map((t) => [t.id, 0]));
  let totalComplaintReviews = 0;
  let taggedComplaintReviews = 0;

  // Compute per-store metrics
  const computedStores = [];
  for (const s of stores) {
    const summary = storeSummaryByCode.get(s.store_code);
    const storeReviews = (reviewsByStore.get(s.store_code) || [])
      .filter((r) => r.rating != null);

    // Restrict sampled reviews to last 24 months for trend & complaint metrics, while keeping all for earliest date
    const reviews24m = storeReviews.filter((r) => {
      if (!r.published_at) return true;
      const age = daysBetween(r.published_at, refDateIso);
      return age == null || (age >= -2 && age <= cutoff24mDays);
    });

    const currentRating = summary?.google_rating ?? s.locator_rating ?? null;
    const reviewCount = summary?.google_review_count ?? s.locator_review_count ?? 0;

    // 90-day and 365-day sampled reviews
    const r90 = storeReviews.filter((r) => {
      const age = r.published_at ? daysBetween(r.published_at, refDateIso) : null;
      return age != null && age >= -2 && age <= 90;
    });
    const r365 = storeReviews.filter((r) => {
      const age = r.published_at ? daysBetween(r.published_at, refDateIso) : null;
      return age != null && age >= -2 && age <= 365;
    });

    const mean90 = r90.length > 0 ? r90.reduce((a, b) => a + b.rating, 0) / r90.length : null;
    const mean365 = r365.length > 0 ? r365.reduce((a, b) => a + b.rating, 0) / r365.length : null;

    const delta90 = mean90 != null && currentRating != null ? round(mean90 - currentRating, 2) : null;
    const delta365 = mean365 != null && currentRating != null ? round(mean365 - currentRating, 2) : null;

    const samplePool = reviews24m.length > 0 ? reviews24m : storeReviews;
    const lowStarCount = samplePool.filter((r) => r.rating <= 2).length;
    const lowStarShare = samplePool.length > 0 ? lowStarCount / samplePool.length : 0;

    // Theme counts for this store (1-3 star reviews)
    const themeCounts = {};
    const storeComplaints = samplePool.filter((r) => r.rating <= 3);
    for (const r of storeComplaints) {
      totalComplaintReviews++;
      if (r.themes && r.themes.length > 0) {
        taggedComplaintReviews++;
        for (const t of r.themes) {
          themeCounts[t] = (themeCounts[t] || 0) + 1;
          globalThemeCounts[t] = (globalThemeCounts[t] || 0) + 1;
        }
      }
    }

    const sortedThemes = Object.entries(themeCounts).sort((a, b) => b[1] - a[1]);
    // Hide complaint theme on stores whose 1-2 star share is 0%
    const topThemeId = lowStarCount > 0 ? (sortedThemes[0]?.[0] || null) : null;

    const healthScore = computeHealthScore({
      rating: currentRating,
      delta90,
      lowStarShare,
      reviewCount,
    });

    // Opening date check (last 18 months = 548 days)
    const openingAgeDays = s.opening_date ? daysBetween(s.opening_date, refDateIso) : null;
    const isConfirmedNew = openingAgeDays != null && openingAgeDays >= 0 && openingAgeDays <= 548;

    // Inferred new store: no explicit opening date, low total review count (<= 120),
    // and all sampled reviews are within the last 18 months (with >= 2 sampled reviews)
    const allSampledRecent = storeReviews.length >= 2 && storeReviews.every((r) => {
      const age = r.published_at ? daysBetween(r.published_at, refDateIso) : null;
      return age != null && age <= 548;
    });
    const isInferredNew = !s.opening_date && reviewCount > 0 && reviewCount <= 120 && allSampledRecent;

    computedStores.push({
      code: s.store_code,
      name: s.name,
      city: s.city,
      state: s.state,
      address: s.address,
      lat: s.lat,
      lng: s.lng,
      store_type: s.store_type,
      location_type: s.location_type,
      opening_date: s.opening_date,
      is_new_18m: isConfirmedNew || isInferredNew,
      new_store_source: isConfirmedNew ? 'confirmed' : isInferredNew ? 'inferred' : null,
      rating: currentRating != null ? round(currentRating, 2) : null,
      review_count: reviewCount,
      sampled_reviews: samplePool.length,
      r90_count: r90.length,
      r90_mean: mean90 != null ? round(mean90, 2) : null,
      delta_90d: delta90,
      delta_365d: delta365,
      low_star_count: lowStarCount,
      low_star_share: round(lowStarShare * 100, 1),
      top_theme: topThemeId,
      themes: themeCounts,
      health_score: healthScore,
      maps_url: s.google_maps_url || null,
      live_google_matched: s._fetch_method !== 'locator_fallback' && summary?.google_rating != null,
    });
  }

  // City-level aggregates & medians
  const storesByCity = new Map();
  for (const st of computedStores) {
    if (!storesByCity.has(st.city)) storesByCity.set(st.city, []);
    storesByCity.get(st.city).push(st);
  }

  const cityMedianRating = new Map();
  const cities = [];
  for (const [city, list] of storesByCity.entries()) {
    const ratings = list.map((s) => s.rating).filter((v) => v != null);
    const scores = list.map((s) => s.health_score).filter((v) => v != null);
    const medRating = round(median(ratings), 2);
    const avgRating = ratings.length ? round(ratings.reduce((a, b) => a + b, 0) / ratings.length, 2) : null;
    const medHealth = round(median(scores), 1);
    const avgHealth = scores.length ? round(scores.reduce((a, b) => a + b, 0) / scores.length, 1) : null;
    cityMedianRating.set(city, medRating);

    // Distribution buckets
    let critical = 0; // < 55
    let watch = 0;    // 55 - 74.9
    let healthy = 0;  // 75 - 87.9
    let strong = 0;   // >= 88
    const cityThemes = {};
    let totalSampled = 0;
    let totalLowStar = 0;

    for (const s of list) {
      if (s.health_score < 55) critical++;
      else if (s.health_score < 75) watch++;
      else if (s.health_score < 88) healthy++;
      else strong++;

      totalSampled += s.sampled_reviews;
      totalLowStar += s.low_star_count;
      for (const [t, c] of Object.entries(s.themes)) {
        cityThemes[t] = (cityThemes[t] || 0) + c;
      }
    }

    const topCityTheme = Object.entries(cityThemes).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const state = list[0]?.state || 'Unknown';

    cities.push({
      city,
      state,
      store_count: list.length,
      median_rating: medRating,
      avg_rating: avgRating,
      median_health: medHealth,
      avg_health: avgHealth,
      low_star_share: totalSampled > 0 ? round((totalLowStar / totalSampled) * 100, 1) : 0,
      top_theme: topCityTheme,
      buckets: { critical, watch, healthy, strong },
      new_stores_count: 0,
      new_stores_below_median: 0,
    });
  }

  // Flag new stores against city median (ONLY if store has >= 10 reviews)
  const cityByName = new Map(cities.map((c) => [c.city, c]));
  const newStores = [];
  for (const st of computedStores) {
    const med = cityMedianRating.get(st.city) ?? null;
    st.city_median_rating = med;
    st.below_city_median = st.rating != null && med != null && st.review_count >= NEW_STORE_MIN_REVIEWS_TO_FLAG
      ? st.rating < med
      : false;
    st.delta_vs_city_median = st.rating != null && med != null ? round(st.rating - med, 2) : null;

    if (st.is_new_18m) {
      const cObj = cityByName.get(st.city);
      if (cObj) {
        cObj.new_stores_count++;
        if (st.below_city_median) cObj.new_stores_below_median++;
      }
      newStores.push(st);
    }
  }

  // Sort new stores: flagged below median first, then largest negative gap vs city median
  newStores.sort((a, b) => {
    if (a.below_city_median !== b.below_city_median) return a.below_city_median ? -1 : 1;
    return (a.delta_vs_city_median ?? 99) - (b.delta_vs_city_median ?? 99);
  });

  // Sort cities by store count descending
  cities.sort((a, b) => b.store_count - a.store_count);

  // "Falling fastest": Top 50 stores with biggest 90-day rating drop.
  // Strict rule: at least 5 sampled reviews AND at least 3 in the last 90 days,
  // and ONLY verbatim quotes rated 1-3 stars (never 4 or 5 stars).
  const fallingCandidates = computedStores
    .filter((s) => s.delta_90d != null && s.delta_90d < 0 && s.sampled_reviews >= FALLING_MIN_SAMPLED_REVIEWS && s.r90_count >= FALLING_MIN_RECENT_90D_REVIEWS)
    .sort((a, b) => {
      if (a.delta_90d !== b.delta_90d) return a.delta_90d - b.delta_90d;
      if (b.r90_count !== a.r90_count) return b.r90_count - a.r90_count;
      return b.review_count - a.review_count;
    });

  const fallingFastest = fallingCandidates.slice(0, 50).map((st) => {
    const storeReviews = (reviewsByStore.get(st.code) || [])
      .filter((r) => r.rating != null && r.rating <= 3 && r.text && r.text.trim().length >= 12);

    // Prefer recent (<= 90d) 1-2 star reviews first, then older 1-3 star reviews (never 4 or 5 stars)
    const scoredQuotes = storeReviews.map((r) => {
      const age = r.published_at ? daysBetween(r.published_at, refDateIso) : 9999;
      const isRecent = age != null && age <= 90;
      const isLow = r.rating <= 2;
      const score = (isRecent ? 100 : 0) + (isLow ? 50 : 20) - (age != null ? Math.min(age, 1000) / 100 : 10);
      return { r, score };
    }).sort((a, b) => b.score - a.score);

    const quotes = scoredQuotes.slice(0, 3).map(({ r }) => ({
      rating: r.rating,
      date: r.published_at ? r.published_at.slice(0, 10) : null,
      themes: r.themes || [],
      text: r.text.length > 320 ? `${r.text.slice(0, 317).trim()}...` : r.text,
    }));

    return {
      code: st.code,
      name: st.name,
      city: st.city,
      state: st.state,
      rating: st.rating,
      r90_mean: st.r90_mean,
      delta_90d: st.delta_90d,
      r90_count: st.r90_count,
      sampled_reviews: st.sampled_reviews,
      review_count: st.review_count,
      low_star_share: st.low_star_share,
      health_score: st.health_score,
      driving_theme: st.top_theme || quotes.flatMap((q) => q.themes)[0] || null,
      maps_url: st.maps_url,
      quotes,
    };
  });

  // National summary KPIs
  const allRatings = computedStores.map((s) => s.rating).filter((v) => v != null);
  const allHealth = computedStores.map((s) => s.health_score).filter((v) => v != null);
  const totalReviewsAcrossNetwork = computedStores.reduce((sum, s) => sum + (s.review_count || 0), 0);
  const totalSampled24m = computedStores.reduce((sum, s) => sum + s.sampled_reviews, 0);
  const totalLowStar24m = computedStores.reduce((sum, s) => sum + s.low_star_count, 0);

  const themeBreakdown = THEMES.map((t) => ({
    id: t.id,
    label: t.label,
    count: globalThemeCounts[t.id] || 0,
    share_of_tagged: taggedComplaintReviews > 0 ? round(((globalThemeCounts[t.id] || 0) / taggedComplaintReviews) * 100, 1) : 0,
  })).sort((a, b) => b.count - a.count);

  const liveGoogleMatchedCount = computedStores.filter((s) => s.live_google_matched).length;
  const newStoresEvaluatedCount = newStores.filter((s) => (s.review_count || 0) >= NEW_STORE_MIN_REVIEWS_TO_FLAG).length;

  const dashboardPayload = {
    meta: {
      snapshot_date: SNAPSHOT_DATE,
      generated_at: new Date().toISOString(),
      store_source: storesPayload.meta.source,
      review_source: reviewsPayload.meta.source,
      total_stores: computedStores.length,
      deduplicated_stores_removed: deduplicatedCount,
      excluded_zero_review_stores: excludedZeroReviews,
      excluded_zero_sampled_stores: excludedZeroSampled,
      falling_min_sampled_reviews: FALLING_MIN_SAMPLED_REVIEWS,
      falling_min_recent_reviews: FALLING_MIN_RECENT_90D_REVIEWS,
      new_store_min_reviews_to_flag: NEW_STORE_MIN_REVIEWS_TO_FLAG,
      dropped_partial_month: droppedPartialMonth,
      stores_with_live_google_data: liveGoogleMatchedCount,
      stores_with_sampled_reviews: computedStores.length,
      total_sampled_reviews: reviews.length,
      sampled_reviews_24m: totalSampled24m,
      total_network_google_reviews: totalReviewsAcrossNetwork,
      keyword_tagged_reviews: keywordMatchedCount,
      llm_classified_reviews: llmProcessed,
      llm_model: GEMINI_API_KEY ? GEMINI_MODEL : null,
      unique_cities: cities.length,
      unique_states: new Set(computedStores.map((s) => s.state)).size,
      confirmed_new_stores_18m: newStores.filter((s) => s.new_store_source === 'confirmed').length,
      inferred_new_stores_18m: newStores.filter((s) => s.new_store_source === 'inferred').length,
      privacy_guarantee: 'Zero reviewer names, user IDs, profile URLs, or avatars are stored in any raw or derived dataset.',
    },
    national: {
      median_rating: round(median(allRatings), 2),
      avg_rating: allRatings.length ? round(allRatings.reduce((a, b) => a + b, 0) / allRatings.length, 2) : null,
      median_health_score: round(median(allHealth), 1),
      avg_health_score: allHealth.length ? round(allHealth.reduce((a, b) => a + b, 0) / allHealth.length, 1) : null,
      low_star_share_24m: totalSampled24m > 0 ? round((totalLowStar24m / totalSampled24m) * 100, 1) : 0,
      stores_falling_90d: fallingCandidates.length,
      new_stores_total: newStores.length,
      new_stores_evaluated: newStoresEvaluatedCount,
      new_stores_below_median: newStores.filter((s) => s.below_city_median).length,
      health_distribution: {
        critical: computedStores.filter((s) => s.health_score < 55).length,
        watch: computedStores.filter((s) => s.health_score >= 55 && s.health_score < 75).length,
        healthy: computedStores.filter((s) => s.health_score >= 75 && s.health_score < 88).length,
        strong: computedStores.filter((s) => s.health_score >= 88).length,
      },
    },
    themes: THEMES.map((t) => ({ id: t.id, label: t.label })),
    theme_breakdown: themeBreakdown,
    monthly_low_star: monthlySeries,
    falling_fastest: fallingFastest,
    new_stores: newStores.map(({ address, themes, ...rest }) => rest),
    cities,
    // Compact store rows for fast static loading in the national table
    stores: computedStores.map((s) => ({
      code: s.code,
      name: s.name,
      city: s.city,
      state: s.state,
      store_type: s.store_type,
      opening_date: s.opening_date,
      is_new_18m: s.is_new_18m,
      new_store_source: s.new_store_source,
      rating: s.rating,
      review_count: s.review_count,
      sampled_reviews: s.sampled_reviews,
      delta_90d: s.delta_90d,
      delta_365d: s.delta_365d,
      low_star_share: s.low_star_share,
      top_theme: s.top_theme,
      health_score: s.health_score,
      below_city_median: s.below_city_median,
      city_median_rating: s.city_median_rating,
      maps_url: s.maps_url,
    })),
  };

  const datedDashPath = path.join(SNAPSHOTS_DIR, `dashboard-${SNAPSHOT_DATE}.json`);
  const latestDashPath = path.join(DATA_DIR, 'dashboard-data.json');
  fs.writeFileSync(datedDashPath, JSON.stringify(dashboardPayload));
  fs.writeFileSync(latestDashPath, JSON.stringify(dashboardPayload));

  console.log('\n[3-tag-and-compute] Summary:');
  console.log(`  - Stores computed:        ${computedStores.length}`);
  console.log(`  - National avg health:    ${dashboardPayload.national.avg_health_score} (median ${dashboardPayload.national.median_health_score})`);
  console.log(`  - Sampled 1-2★ share 24m: ${dashboardPayload.national.low_star_share_24m}%`);
  console.log(`  - Falling 90d stores:     ${fallingCandidates.length} (top 50 captured with verbatim quotes)`);
  console.log(`  - New stores (18m):       ${newStores.length} (${dashboardPayload.meta.confirmed_new_stores_18m} confirmed, ${dashboardPayload.meta.inferred_new_stores_18m} inferred; ${dashboardPayload.national.new_stores_below_median} below city median)`);
  console.log(`  - Top complaint themes:   ${themeBreakdown.slice(0, 4).map((t) => `${t.label} (${t.count})`).join(', ')}`);
  console.log(`  - Payload size:           ${(fs.statSync(latestDashPath).size / 1024).toFixed(1)} KB`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

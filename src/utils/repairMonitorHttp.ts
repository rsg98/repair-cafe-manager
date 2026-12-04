/**
 * @file repairMonitorHttp.ts
 *
 * Pure, dependency-free Drupal 10 HTTP protocol client and session batch runner
 * for RepairMonitor.org (`https://www.repairmonitor.org`).
 *
 * Handles:
 *   1. Form token & dynamic metadata extraction from `/en/user/login` and `/en/node/add/repair`.
 *   2. Cookie-authenticated Drupal login (`SSESS...`) and connection verification.
 *   3. Pre-flight server deduplication via read-only `/en/jsonapi/node/repair`.
 *   4. Cached autocomplete & `taxonomy_term--kind_product` category lookups.
 *   5. Sequential per-repair validation & form submission (`DRY_RUN`, `SAVE_DRAFT`, `COMPLETE_REPAIR`).
 *
 * Architectural Note: Mirrored identically between `src/utils/repairMonitorHttp.ts`
 * and `functions/src/repairMonitorHttp.ts` so Vitest can test the complete HTTP
 * state machine offline against `repair-form.html` fixtures without `firebase-admin`.
 */

import {
  AutocompleteSuggestionOption,
  RepairItemLike,
  RepairMonitorFormFields,
  VALID_REPAIR_MONITOR_CATEGORY_IDS,
  assignSessionReferenceNumbers,
  buildAndValidateRepairMonitorFormPayload,
  classifyRepairItemForRepairMonitor,
  extractStructuredItemFields,
  matchBrandAutocompleteOption,
  matchProductAutocompleteOption,
  resolveFallbackRepairMonitorCategory,
} from './repairMonitorValidation';

export const DEFAULT_REPAIR_MONITOR_BASE_URL = 'https://www.repairmonitor.org';
export const DEFAULT_POLITE_DELAY_MS = 400;

export interface ParsedRepairFormMetadata {
  formBuildId: string;
  formToken: string;
  changed: string;
  cafeNodeId: number | null;
  cafeNumber: string | null;
  kindProductAutocompletePath: string;
  brandAutocompletePath: string;
}

export interface DiscoveredRepairMonitorCafe {
  cookieHeader: string;
  cafeNodeId: number | null;
  cafeNumber: string | null;
  initialFormMeta: ParsedRepairFormMetadata;
}

export type ItemRunOutcomeStatus =
  | 'SYNCED_COMPLETE'
  | 'SYNCED_DRAFT'
  | 'DRY_RUN_VALID'
  | 'DEFERRED_TAKEN_HOME'
  | 'SKIPPED_UNASSESSED'
  | 'FAILED';

export interface ItemSyncRunOutcome {
  repairId: string;
  status: ItemRunOutcomeStatus;
  referenceNumber?: number;
  referenceId?: string;
  alreadyExistedRemotely?: boolean;
  error?: string;
  previewFields?: RepairMonitorFormFields;
}

export interface ExistingSyncRecordLike {
  status?: string;
  referenceNumber?: number;
  referenceId?: string;
}

export interface RepairItemWithSyncLike extends RepairItemLike {
  repairMonitorSync?: ExistingSyncRecordLike;
}

export interface SessionSyncRunOptions {
  sessionDate: string; // YYYY-MM-DD
  isTestSession: boolean;
  items: ReadonlyArray<RepairItemWithSyncLike>;
  mode: 'DRY_RUN' | 'SAVE_DRAFT' | 'COMPLETE_REPAIR';
  username: string;
  password: string;
  targetRepairId?: string;
  retryFailedOnly?: boolean;
  forceResync?: boolean;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  politeDelayMs?: number;
}

export interface SessionSyncRunResult {
  cafeNodeId: number | null;
  cafeNumber: string | null;
  mode: 'DRY_RUN' | 'SAVE_DRAFT' | 'COMPLETE_REPAIR';
  outcomes: ItemSyncRunOutcome[];
  syncedCount: number;
  draftCount: number;
  dryRunValidCount: number;
  failedCount: number;
  deferredTakenHomeCount: number;
  skippedCount: number;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

function extractInputAttribute(
  html: string,
  inputNameOrId: { name?: string; id?: string },
  attrName: string
): string | null {
  const inputTags = html.match(/<input\b[^>]*>/gi) || [];
  for (const tag of inputTags) {
    if (inputNameOrId.name) {
      const nameMatch = tag.match(/\bname="([^"]*)"/i);
      if (!nameMatch || decodeHtmlEntities(nameMatch[1]) !== inputNameOrId.name) {
        continue;
      }
    }
    if (inputNameOrId.id) {
      const idMatch = tag.match(/\bid="([^"]*)"/i);
      if (!idMatch || decodeHtmlEntities(idMatch[1]) !== inputNameOrId.id) {
        continue;
      }
    }
    const attrRegex = new RegExp(`\\b${attrName}="([^"]*)"`, 'i');
    const attrMatch = tag.match(attrRegex);
    if (attrMatch) {
      return decodeHtmlEntities(attrMatch[1]);
    }
  }
  return null;
}

/**
 * Parses `<form id="user-login-form">` HTML from `/en/user/login` to extract `form_build_id`.
 */
export function parseLoginFormHtml(html: string): { formBuildId: string } {
  const formMatch = html.match(/<form\b[^>]*id="user-login-form"[^>]*>([\s\S]*?)<\/form>/i);
  const scope = formMatch ? formMatch[0] : html;
  const formBuildId = extractInputAttribute(scope, { name: 'form_build_id' }, 'value');
  if (!formBuildId) {
    throw new Error('Could not find form_build_id on RepairMonitor login page.');
  }
  return { formBuildId };
}

/**
 * Parses `<form id="node-repair-form">` HTML from `/en/node/add/repair` to extract
 * CSRF tokens (`form_build_id`, `form_token`, `changed`), the café's Drupal node ID
 * (`selection_repair_cafe`), café reference prefix (`0435`), and live autocomplete paths.
 */
export function parseRepairNodeFormHtml(html: string): ParsedRepairFormMetadata {
  const formMatch = html.match(/<form\b[^>]*id="node-repair-form"[^>]*>([\s\S]*?)<\/form>/i);
  if (!formMatch) {
    throw new Error(
      'Authenticated repair form (node-repair-form) was not returned by RepairMonitor. Check account permissions or login credentials.'
    );
  }
  const scope = formMatch[0];

  const formBuildId = extractInputAttribute(scope, { name: 'form_build_id' }, 'value');
  const formToken = extractInputAttribute(scope, { name: 'form_token' }, 'value');
  const changed = extractInputAttribute(scope, { name: 'changed' }, 'value') ?? '';

  if (!formBuildId || !formToken) {
    throw new Error(
      'Missing form_build_id or form_token in RepairMonitor node/add/repair HTML.'
    );
  }

  const kindProductAutocompletePath =
    extractInputAttribute(
      scope,
      { id: 'edit-field-kind-product-0-target-id' },
      'data-autocomplete-path'
    ) || '/en/kind_product_autocomplete';

  const brandAutocompletePath =
    extractInputAttribute(
      scope,
      { id: 'edit-field-brand-0-target-id' },
      'data-autocomplete-path'
    ) || '/en/brand_autocomplete';

  const repairerAutocompletePath =
    extractInputAttribute(
      scope,
      { id: 'edit-field-repairer-0-target-id' },
      'data-autocomplete-path'
    ) || '';

  let cafeNodeId: number | null = null;
  const cafeNodeMatch = repairerAutocompletePath.match(/[?&]selection_repair_cafe=(\d+)/);
  if (cafeNodeMatch) {
    cafeNodeId = Number(cafeNodeMatch[1]);
  }

  let cafeNumber: string | null = null;
  const prefixMatch = scope.match(/<span\s+class="field-prefix">\s*(\d+)_/i);
  if (prefixMatch) {
    cafeNumber = prefixMatch[1];
  }

  return {
    formBuildId,
    formToken,
    changed,
    cafeNodeId,
    cafeNumber,
    kindProductAutocompletePath,
    brandAutocompletePath,
  };
}

/**
 * Extracts human-readable error messages when Drupal re-renders a `200 OK` HTML form
 * response instead of redirecting (`302` / `303`) after a `POST`.
 */
export function extractDrupalErrorMessages(html: string): string {
  const messages: string[] = [];

  // 1. Standard Drupal `.messages--error` blocks
  const errorBlockRegex = /class="[^"]*messages--error[^"]*"[^>]*>([\s\S]*?)<\/div>/gi;
  let blockMatch = errorBlockRegex.exec(html);
  while (blockMatch) {
    const clean = stripHtmlTags(blockMatch[1]);
    if (clean) messages.push(clean);
    blockMatch = errorBlockRegex.exec(html);
  }

  // 2. BigPipe JSON replacement payloads for StatusMessages
  const bigPipeRegex =
    /<script\s+type="application\/vnd\.drupal-ajax"[^>]*StatusMessages[^>]*>([\s\S]*?)<\/script>/gi;
  let bpMatch = bigPipeRegex.exec(html);
  while (bpMatch) {
    try {
      const commands = JSON.parse(bpMatch[1].trim()) as Array<{ data?: string }>;
      for (const cmd of commands) {
        if (cmd.data && cmd.data.includes('error')) {
          const clean = stripHtmlTags(cmd.data);
          if (clean) messages.push(clean);
        }
      }
    } catch {
      // Ignore non-JSON script contents
    }
    bpMatch = bigPipeRegex.exec(html);
  }

  if (messages.length > 0) {
    return messages.join(' | ').slice(0, 400);
  }

  return 'RepairMonitor rejected the form submission (HTTP 200 form re-render without redirect).';
}

function stripHtmlTags(rawHtml: string): string {
  return decodeHtmlEntities(
    rawHtml
      .replace(/<h2[^>]*class="visually-hidden"[^>]*>[\s\S]*?<\/h2>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/**
 * Extracts `Set-Cookie` headers across both Node 24 (`getSetCookie()`) and Fetch polyfills,
 * updating `cookieJar` (`cookieName -> cookieValue`).
 */
export function updateCookieJarFromHeaders(
  headers: Headers,
  cookieJar: Map<string, string>
): void {
  const typedHeaders = headers as Headers & { getSetCookie?: () => string[] };
  let rawCookies: string[] = [];

  if (typeof typedHeaders.getSetCookie === 'function') {
    rawCookies = typedHeaders.getSetCookie();
  } else {
    const single = headers.get('set-cookie');
    if (single) {
      // Split carefully on comma boundaries that start a new `key=value` cookie pair
      rawCookies = single.split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    }
  }

  for (const raw of rawCookies) {
    const firstPair = raw.split(';')[0]?.trim();
    if (!firstPair) continue;
    const eqIdx = firstPair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPair.slice(0, eqIdx).trim();
    const val = firstPair.slice(eqIdx + 1).trim();
    if (val === '' || val === 'deleted') {
      cookieJar.delete(name);
    } else {
      cookieJar.set(name, val);
    }
  }
}

export function formatCookieHeader(cookieJar: ReadonlyMap<string, string>): string {
  return Array.from(cookieJar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function resolveUrl(baseUrl: string, pathOrUrl: string): string {
  if (/^https?:\/\//i.test(pathOrUrl)) {
    return pathOrUrl;
  }
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const cleanPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
  return `${cleanBase}${cleanPath}`;
}

/**
 * Authenticates against `/en/user/login` and fetches `/en/node/add/repair` once
 * (strictly read-only on the repair form; zero repair submissions) to verify
 * credentials and dynamically discover the café's Drupal node ID and prefix.
 */
export async function verifyAndDiscoverCafe(
  username: string,
  password: string,
  options: { baseUrl?: string; fetchImpl?: typeof fetch } = {}
): Promise<DiscoveredRepairMonitorCafe> {
  const baseUrl = options.baseUrl ?? DEFAULT_REPAIR_MONITOR_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const cookieJar = new Map<string, string>();

  // 1. GET /en/user/login to obtain form_build_id
  const loginPageUrl = resolveUrl(baseUrl, '/en/user/login');
  const loginGetRes = await fetchImpl(loginPageUrl, {
    method: 'GET',
    redirect: 'follow',
  });
  updateCookieJarFromHeaders(loginGetRes.headers, cookieJar);
  if (!loginGetRes.ok) {
    throw new Error(
      `Failed to load RepairMonitor login page (HTTP ${loginGetRes.status}).`
    );
  }
  const loginHtml = await loginGetRes.text();
  const { formBuildId } = parseLoginFormHtml(loginHtml);

  // 2. POST /en/user/login with credentials
  const loginBody = new URLSearchParams({
    name: username.trim(),
    pass: password,
    form_build_id: formBuildId,
    form_id: 'user_login_form',
    op: 'Log in',
  });

  const initialCookie = formatCookieHeader(cookieJar);
  const loginPostHeaders: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  if (initialCookie) {
    loginPostHeaders.Cookie = initialCookie;
  }

  const loginPostRes = await fetchImpl(loginPageUrl, {
    method: 'POST',
    headers: loginPostHeaders,
    body: loginBody.toString(),
    redirect: 'manual',
  });
  updateCookieJarFromHeaders(loginPostRes.headers, cookieJar);

  const isRedirect = loginPostRes.status === 302 || loginPostRes.status === 303;
  const hasSessionCookie = Array.from(cookieJar.keys()).some((k) =>
    /^S?SESS/i.test(k)
  );
  if (!isRedirect || !hasSessionCookie) {
    if (loginPostRes.status === 200) {
      const errHtml = await loginPostRes.text();
      const reason = extractDrupalErrorMessages(errHtml);
      throw new Error(`RepairMonitor login failed: ${reason}`);
    }
    throw new Error(
      `RepairMonitor login failed (HTTP ${loginPostRes.status}; session cookie established: ${hasSessionCookie}).`
    );
  }

  const cookieHeader = formatCookieHeader(cookieJar);

  // 3. GET /en/node/add/repair to confirm access and discover café metadata + tokens
  const formUrl = resolveUrl(baseUrl, '/en/node/add/repair');
  const formGetRes = await fetchImpl(formUrl, {
    method: 'GET',
    headers: { Cookie: cookieHeader },
    redirect: 'manual',
  });
  updateCookieJarFromHeaders(formGetRes.headers, cookieJar);

  if (formGetRes.status !== 200) {
    throw new Error(
      `RepairMonitor denied access to /en/node/add/repair (HTTP ${formGetRes.status}). Verify that this account is linked to an active Repair Café.`
    );
  }

  const formHtml = await formGetRes.text();
  const initialFormMeta = parseRepairNodeFormHtml(formHtml);

  return {
    cookieHeader: formatCookieHeader(cookieJar),
    cafeNodeId: initialFormMeta.cafeNodeId,
    cafeNumber: initialFormMeta.cafeNumber,
    initialFormMeta,
  };
}

interface JsonApiRepairListResponse {
  data?: Array<{
    attributes?: {
      field_reference_number?: number | null;
      field_reference_id?: string | null;
    };
  }>;
  links?: {
    next?: { href?: string } | string;
  };
}

/**
 * Queries RepairMonitor's public read-only JSON:API (`/en/jsonapi/node/repair`)
 * for all repairs already submitted under `cafeNodeId` on `sessionDate` (`YYYY-MM-DD`).
 * Returns a map of `referenceNumber -> referenceId` so retries never double-submit.
 */
export async function fetchExistingRemoteReferenceNumbers(params: {
  cafeNodeId: number | null;
  sessionDate: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<Map<number, string>> {
  const existing = new Map<number, string>();
  if (!params.cafeNodeId) {
    return existing;
  }

  const baseUrl = params.baseUrl ?? DEFAULT_REPAIR_MONITOR_BASE_URL;
  const fetchImpl = params.fetchImpl ?? fetch;

  let nextUrl: string | null = resolveUrl(
    baseUrl,
    `/en/jsonapi/node/repair?filter[field_repair_cafe.meta.drupal_internal__target_id]=${encodeURIComponent(
      String(params.cafeNodeId)
    )}&filter[field_repair_date]=${encodeURIComponent(
      params.sessionDate
    )}&page[limit]=50`
  );

  let pageGuard = 0;
  while (nextUrl && pageGuard < 10) {
    pageGuard++;
    const res = await fetchImpl(nextUrl, { method: 'GET' });
    if (!res.ok) {
      break;
    }
    const payload = (await res.json()) as JsonApiRepairListResponse;
    for (const node of payload.data ?? []) {
      const refNum = node.attributes?.field_reference_number;
      const refId = node.attributes?.field_reference_id ?? '';
      if (typeof refNum === 'number' && Number.isInteger(refNum) && refNum >= 1) {
        existing.set(refNum, refId || String(refNum));
      }
    }

    const rawNext = payload.links?.next;
    if (typeof rawNext === 'string' && rawNext) {
      nextUrl = resolveUrl(baseUrl, rawNext);
    } else if (rawNext && typeof rawNext === 'object' && rawNext.href) {
      nextUrl = resolveUrl(baseUrl, rawNext.href);
    } else {
      nextUrl = null;
    }
  }

  return existing;
}

interface JsonApiKindProductResponse {
  data?: Array<{
    relationships?: {
      field_category?: {
        data?: {
          meta?: {
            drupal_internal__target_id?: number | string;
          };
        } | null;
      };
    };
  }>;
}

async function sleep(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Executes a complete RepairMonitor session (or single-item) synchronisation run:
 *   - Enforces hard test-session block (`isTestSession === true` throws immediately unless `DRY_RUN`).
 *   - Authenticates once and dynamically discovers autocomplete paths & café node ID.
 *   - Queries `/en/jsonapi/node/repair` to deduplicate already-submitted reference numbers.
 *   - Resolves product, category, and brand via cached read-only autocomplete & JSON:API calls.
 *   - Validates every form payload with the shared client-side validator.
 *   - In `DRY_RUN` mode: returns full validation outcomes with ZERO `POST /en/node/add/repair` calls.
 *   - In `SAVE_DRAFT` / `COMPLETE_REPAIR` mode: fetches fresh CSRF tokens per item and submits.
 */
export async function executeSessionRepairMonitorRun(
  options: SessionSyncRunOptions
): Promise<SessionSyncRunResult> {
  if (options.isTestSession && options.mode !== 'DRY_RUN') {
    throw new Error(
      'Refusing to submit a Test / Training session to live RepairMonitor.org.'
    );
  }

  const baseUrl = options.baseUrl ?? DEFAULT_REPAIR_MONITOR_BASE_URL;
  const fetchImpl = options.fetchImpl ?? fetch;
  const politeDelayMs = options.politeDelayMs ?? DEFAULT_POLITE_DELAY_MS;

  // 1. Authenticate and discover café metadata + initial form tokens
  const discovered = await verifyAndDiscoverCafe(options.username, options.password, {
    baseUrl,
    fetchImpl,
  });

  // 2. Fetch existing remote reference numbers for idempotency / deduplication
  const existingRemoteRefs = await fetchExistingRemoteReferenceNumbers({
    cafeNodeId: discovered.cafeNodeId,
    sessionDate: options.sessionDate,
    baseUrl,
    fetchImpl,
  });

  // 3. Deterministically assign reference numbers across all session items
  const refNumberByItemId = assignSessionReferenceNumbers(
    options.items,
    new Set(existingRemoteRefs.keys())
  );

  // Filter target items when syncing a single resolved Taken Home item or retrying failed items
  const itemsToProcess = options.items.filter((item) => {
    if (options.targetRepairId) {
      return item.id === options.targetRepairId;
    }
    if (options.retryFailedOnly) {
      return item.repairMonitorSync?.status === 'FAILED';
    }
    return true;
  });

  // In-memory batch caches to avoid redundant autocomplete / JSON:API requests
  const productAutocompleteCache = new Map<string, AutocompleteSuggestionOption[]>();
  const brandAutocompleteCache = new Map<string, AutocompleteSuggestionOption[]>();
  const productCategoryCache = new Map<string, string | null>();

  async function queryAutocomplete(
    path: string,
    queryText: string,
    cache: Map<string, AutocompleteSuggestionOption[]>
  ): Promise<AutocompleteSuggestionOption[]> {
    const key = queryText.trim().toLowerCase();
    if (!key) return [];
    const cached = cache.get(key);
    if (cached) return cached;

    const sep = path.includes('?') ? '&' : '?';
    const url = resolveUrl(baseUrl, `${path}${sep}q=${encodeURIComponent(queryText.trim())}`);
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Cookie: discovered.cookieHeader },
    });
    if (!res.ok) {
      return [];
    }
    const parsed = (await res.json()) as AutocompleteSuggestionOption[];
    const list = Array.isArray(parsed) ? parsed : [];
    cache.set(key, list);
    return list;
  }

  async function lookupKindProductCategoryId(productName: string): Promise<string | null> {
    const key = productName.trim().toLowerCase();
    if (productCategoryCache.has(key)) {
      return productCategoryCache.get(key) ?? null;
    }
    const url = resolveUrl(
      baseUrl,
      `/en/jsonapi/taxonomy_term/kind_product?filter[name]=${encodeURIComponent(
        productName.trim()
      )}&page[limit]=1`
    );
    const res = await fetchImpl(url, { method: 'GET' });
    if (!res.ok) {
      productCategoryCache.set(key, null);
      return null;
    }
    const body = (await res.json()) as JsonApiKindProductResponse;
    const rawTid =
      body.data?.[0]?.relationships?.field_category?.data?.meta
        ?.drupal_internal__target_id;
    const tidStr = rawTid != null ? String(rawTid) : null;
    const validTid =
      tidStr && VALID_REPAIR_MONITOR_CATEGORY_IDS.has(tidStr) ? tidStr : null;
    productCategoryCache.set(key, validTid);
    return validTid;
  }

  const outcomes: ItemSyncRunOutcome[] = [];
  let reusableInitialTokens: ParsedRepairFormMetadata | null =
    discovered.initialFormMeta;
  let postCount = 0;

  for (const item of itemsToProcess) {
    const refNumber = refNumberByItemId.get(item.id) ?? 1;

    //Classify item eligibility first
    const classification = classifyRepairItemForRepairMonitor(
      item,
      options.isTestSession
    );

    if (classification.eligibility === 'DEFERRED_TAKEN_HOME') {
      outcomes.push({
        repairId: item.id,
        status: 'DEFERRED_TAKEN_HOME',
        referenceNumber: refNumber,
      });
      continue;
    }

    if (
      classification.eligibility === 'SKIPPED_UNASSESSED' ||
      classification.eligibility === 'SKIPPED_TEST_SESSION'
    ) {
      outcomes.push({
        repairId: item.id,
        status: 'SKIPPED_UNASSESSED',
      });
      continue;
    }

    // Deduplication check 1: Already confirmed on remote RepairMonitor via JSON:API
    const remoteRefId = existingRemoteRefs.get(refNumber);
    if (remoteRefId && !options.forceResync) {
      outcomes.push({
        repairId: item.id,
        status: 'SYNCED_COMPLETE',
        referenceNumber: refNumber,
        referenceId: remoteRefId,
        alreadyExistedRemotely: true,
      });
      continue;
    }

    // Deduplication check 2: Already stamped locally in Firestore (e.g. draft not yet public in JSON:API)
    const priorStatus = item.repairMonitorSync?.status;
    if (!options.forceResync && options.mode !== 'DRY_RUN') {
      if (priorStatus === 'SYNCED_COMPLETE') {
        outcomes.push({
          repairId: item.id,
          status: 'SYNCED_COMPLETE',
          referenceNumber: item.repairMonitorSync?.referenceNumber ?? refNumber,
          referenceId: item.repairMonitorSync?.referenceId,
        });
        continue;
      }
      if (priorStatus === 'SYNCED_DRAFT' && options.mode === 'SAVE_DRAFT') {
        outcomes.push({
          repairId: item.id,
          status: 'SYNCED_DRAFT',
          referenceNumber: item.repairMonitorSync?.referenceNumber ?? refNumber,
          referenceId: item.repairMonitorSync?.referenceId,
        });
        continue;
      }
    }

    try {
      // Extract structured itemType, brand, and model
      const extracted = extractStructuredItemFields(item.item);

      // Resolve Kind of Product against live autocomplete
      const productSuggestions = await queryAutocomplete(
        discovered.initialFormMeta.kindProductAutocompletePath,
        extracted.canonicalProductQuery,
        productAutocompleteCache
      );
      let matchedProduct = matchProductAutocompleteOption(
        extracted.canonicalProductQuery,
        productSuggestions
      );
      if (
        !matchedProduct &&
        extracted.rawItemType.toLowerCase() !==
          extracted.canonicalProductQuery.toLowerCase()
      ) {
        const rawSuggestions = await queryAutocomplete(
          discovered.initialFormMeta.kindProductAutocompletePath,
          extracted.rawItemType,
          productAutocompleteCache
        );
        matchedProduct = matchProductAutocompleteOption(
          extracted.rawItemType,
          rawSuggestions
        );
      }

      // Resolve Category: inherit RepairMonitor's taxonomy field_category when matched, else fallback
      let categoryId: string | null = null;
      if (matchedProduct) {
        categoryId = await lookupKindProductCategoryId(matchedProduct);
      }
      if (!categoryId) {
        categoryId = resolveFallbackRepairMonitorCategory({
          category: item.item.category,
          powerType: item.item.powerType,
          itemType: extracted.rawItemType,
        });
      }

      // Resolve Brand against live autocomplete (if non-empty)
      let matchedBrand: string | null = null;
      if (extracted.rawBrand) {
        const brandSuggestions = await queryAutocomplete(
          discovered.initialFormMeta.brandAutocompletePath,
          extracted.rawBrand,
          brandAutocompleteCache
        );
        matchedBrand = matchBrandAutocompleteOption(
          extracted.rawBrand,
          brandSuggestions
        );
      }

      // Build and run full client-side validation
      const { fields, validation } = buildAndValidateRepairMonitorFormPayload({
        sessionDate: options.sessionDate,
        referenceNumber: refNumber,
        matchedProductTerm: matchedProduct,
        customProductName: extracted.rawItemType,
        categoryId,
        matchedBrandTerm: matchedBrand,
        customBrandName: extracted.rawBrand,
        modelName: extracted.rawModel,
        customerFaultDescription: item.item.faultDescription,
        repairerName: classification.repairerName,
        defectFound: classification.defectFound,
        repairedValue: classification.repairedValue,
        solutionText: classification.solutionText,
        adviceText: classification.adviceText,
        unfixableReasonId: classification.unfixableReasonId,
        repairabilityScore: classification.repairabilityScore,
        submissionMode: options.mode,
      });

      if (!validation.valid) {
        outcomes.push({
          repairId: item.id,
          status: 'FAILED',
          referenceNumber: refNumber,
          error: `Client validation failed: ${validation.errors.join('; ')}`,
          previewFields: fields,
        });
        continue;
      }

      // Hard stop in DRY_RUN mode: NEVER POST to /en/node/add/repair
      if (options.mode === 'DRY_RUN') {
        outcomes.push({
          repairId: item.id,
          status: 'DRY_RUN_VALID',
          referenceNumber: refNumber,
          previewFields: fields,
        });
        continue;
      }

      // Polite delay before live POST requests after the first submission
      if (postCount > 0) {
        await sleep(politeDelayMs);
      }

      // Reuse the freshly fetched form tokens on the first POST, then fetch fresh tokens per item
      let activeTokens: ParsedRepairFormMetadata;
      if (reusableInitialTokens) {
        activeTokens = reusableInitialTokens;
        reusableInitialTokens = null;
      } else {
        const freshFormRes = await fetchImpl(
          resolveUrl(baseUrl, '/en/node/add/repair'),
          {
            method: 'GET',
            headers: { Cookie: discovered.cookieHeader },
            redirect: 'manual',
          }
        );
        if (freshFormRes.status !== 200) {
          throw new Error(
            `Failed to load fresh repair form tokens (HTTP ${freshFormRes.status}).`
          );
        }
        activeTokens = parseRepairNodeFormHtml(await freshFormRes.text());
      }

      // Assemble complete Drupal 10 node_repair_form URL-encoded POST payload
      const postParams = new URLSearchParams();
      if (activeTokens.changed) {
        postParams.set('changed', activeTokens.changed);
      }
      postParams.set('form_build_id', activeTokens.formBuildId);
      postParams.set('form_token', activeTokens.formToken);
      postParams.set('form_id', 'node_repair_form');
      postParams.set('advanced__active_tab', 'edit-revision-information');

      for (const [fieldKey, fieldVal] of Object.entries(fields)) {
        if (fieldVal !== undefined) {
          postParams.set(fieldKey, String(fieldVal));
        }
      }

      postCount++;
      const postRes = await fetchImpl(resolveUrl(baseUrl, '/en/node/add/repair'), {
        method: 'POST',
        headers: {
          Cookie: discovered.cookieHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: postParams.toString(),
        redirect: 'manual',
      });

      const locationHeader = postRes.headers.get('location') || '';
      const isSuccessRedirect =
        (postRes.status === 302 || postRes.status === 303) &&
        !locationHeader.includes('/user/login');

      if (!isSuccessRedirect) {
        const errBody = postRes.status === 200 ? await postRes.text() : '';
        const errMessage =
          postRes.status === 200
            ? extractDrupalErrorMessages(errBody)
            : `Unexpected HTTP ${postRes.status} on repair submission.`;
        outcomes.push({
          repairId: item.id,
          status: 'FAILED',
          referenceNumber: refNumber,
          error: errMessage,
        });
        continue;
      }

      const compactDate = options.sessionDate.replace(
        /^(\d{4})-(\d{2})-(\d{2})$/,
        '$1_$2$3'
      );
      const paddedRef = String(refNumber).padStart(3, '0');
      const computedRefId = discovered.cafeNumber
        ? `${discovered.cafeNumber}_${compactDate}_${paddedRef}`
        : undefined;

      outcomes.push({
        repairId: item.id,
        status: options.mode === 'SAVE_DRAFT' ? 'SYNCED_DRAFT' : 'SYNCED_COMPLETE',
        referenceNumber: refNumber,
        referenceId: computedRefId,
      });
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Unknown RepairMonitor sync error.';
      outcomes.push({
        repairId: item.id,
        status: 'FAILED',
        referenceNumber: refNumber,
        error: message,
      });
    }
  }

  // Tally final run counts across all outcomes
  let syncedCount = 0;
  let draftCount = 0;
  let dryRunValidCount = 0;
  let failedCount = 0;
  let deferredTakenHomeCount = 0;
  let skippedCount = 0;

  for (const out of outcomes) {
    switch (out.status) {
      case 'SYNCED_COMPLETE':
        syncedCount++;
        break;
      case 'SYNCED_DRAFT':
        draftCount++;
        break;
      case 'DRY_RUN_VALID':
        dryRunValidCount++;
        break;
      case 'FAILED':
        failedCount++;
        break;
      case 'DEFERRED_TAKEN_HOME':
        deferredTakenHomeCount++;
        break;
      case 'SKIPPED_UNASSESSED':
        skippedCount++;
        break;
    }
  }

  return {
    cafeNodeId: discovered.cafeNodeId,
    cafeNumber: discovered.cafeNumber,
    mode: options.mode,
    outcomes,
    syncedCount,
    draftCount,
    dryRunValidCount,
    failedCount,
    deferredTakenHomeCount,
    skippedCount,
  };
}

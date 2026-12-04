/**
 * @file repairMonitorValidation.ts
 *
 * Pure, zero-dependency validation, taxonomy mapping, and Drupal 10 form payload
 * builder for automating per-repair submissions to RepairMonitor.org (`/en/node/add/repair`).
 *
 * Retains 100% of the client-side validation rules from `repair-form.html`,
 * `/modules/custom/repair_cafe/js/repairmonitor.js`, HTML5 constraints, and
 * `data-drupal-states` conditional field requirements.
 *
 * Architectural Note: Mirrored identically between `src/utils/repairMonitorValidation.ts`
 * and `functions/src/repairMonitorValidation.ts` with zero external imports so both
 * Vite/Vitest and `functions/tsconfig.json` compile cleanly without shifting `rootDir`.
 */

export type RepairMonitorSubmissionMode =
  | 'DISABLED'
  | 'DRY_RUN'
  | 'SAVE_DRAFT'
  | 'COMPLETE_REPAIR';

export type RepairMonitorCategoryId =
  | '1679'
  | '18706'
  | '1677'
  | '1689'
  | '1683'
  | '1678'
  | '5343'
  | '18707'
  | '1685'
  | '1684'
  | '1690'
  | '1691'
  | '1692'
  | '1693';

export type RepairMonitorFailedReasonId =
  | '19827'
  | '19828'
  | '19829'
  | '19830'
  | '19831'
  | '19832'
  | '19833'
  | '19834'
  | '19835'
  | '23953';

export type RepairMonitorRepairedValue = 'yes' | 'half' | 'no';

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export const REPAIR_MONITOR_UNKNOWN_BRAND = 'Unknown/n.a.';
export const REPAIR_MONITOR_ADD_NEW_PRODUCT = 'Add new product';
export const REPAIR_MONITOR_ADD_NEW_BRAND = 'Add new brand';

export const MAX_CAUSE_OF_FAULT_LENGTH = 255;
export const MAX_AUTOCOMPLETE_TARGET_LENGTH = 1024;
export const MAX_OTHER_TERM_LENGTH = 128;
export const MIN_PRODUCT_BUILD_YEAR = 1900;
export const MAX_PRODUCT_BUILD_YEAR = 2100;

/**
 * Canonical 14 product categories defined in `<select name="field_categorie">` on RepairMonitor.org.
 */
export const REPAIR_MONITOR_CATEGORY_OPTIONS: ReadonlyArray<SelectOption<RepairMonitorCategoryId>> = [
  { value: '1679', label: 'Bicycles' },
  { value: '18706', label: 'Clocks / alarm clocks' },
  { value: '1677', label: 'Computer equipment / phones' },
  { value: '1689', label: 'Display and sound equipment' },
  { value: '1683', label: 'Furniture' },
  { value: '1678', label: 'Household appliances electric' },
  { value: '5343', label: 'Household appliances non-electric' },
  { value: '18707', label: 'Jewelry' },
  { value: '1685', label: 'Other' },
  { value: '1684', label: 'Textile' },
  { value: '1690', label: 'Tools electric' },
  { value: '1691', label: 'Tools non-electric' },
  { value: '1692', label: 'Toys electric' },
  { value: '1693', label: 'Toys non-electric' },
];

export const VALID_REPAIR_MONITOR_CATEGORY_IDS: ReadonlySet<string> = new Set(
  REPAIR_MONITOR_CATEGORY_OPTIONS.map((opt) => opt.value)
);

/**
 * Canonical 10 failure barriers defined in `<select name="field_repair_failed">` on RepairMonitor.org.
 */
export const REPAIR_FAILED_REASON_OPTIONS: ReadonlyArray<SelectOption<RepairMonitorFailedReasonId>> = [
  { value: '19827', label: 'Spare parts not available at repair session' },
  { value: '19828', label: 'Spare parts not available on the market' },
  { value: '19829', label: 'Spare parts too expensive' },
  { value: '19830', label: 'No way to open the product' },
  { value: '19831', label: 'Repair information not available' },
  { value: '19832', label: 'Lack of equipment at repair location' },
  { value: '19833', label: 'Unidentified failure' },
  { value: '19834', label: 'Too time consuming' },
  { value: '19835', label: 'Too worn out' },
  { value: '23953', label: 'No way to fix the product' },
];

export const VALID_REPAIR_FAILED_REASON_IDS: ReadonlySet<string> = new Set(
  REPAIR_FAILED_REASON_OPTIONS.map((opt) => opt.value)
);

/**
 * Maps built-in UK English `ITEM_TYPE_SUGGESTIONS` labels (lowercase) and common
 * synonyms to RepairMonitor's canonical English `kind_product` taxonomy terms
 * and deterministic fallback `field_categorie` IDs.
 */
interface CanonicalProductMapping {
  repairMonitorProduct: string;
  fallbackCategoryId: RepairMonitorCategoryId;
}

const CANONICAL_PRODUCT_MAP: Readonly<Record<string, CanonicalProductMapping>> = {
  // Mains 240V Electrical & Electronic Appliances
  'toaster': { repairMonitorProduct: 'Toaster', fallbackCategoryId: '1678' },
  'kettle': { repairMonitorProduct: 'Electric kettle / Electric jug', fallbackCategoryId: '1678' },
  'vacuum cleaner': { repairMonitorProduct: 'Vacuum cleaner', fallbackCategoryId: '1678' },
  'hoover': { repairMonitorProduct: 'Vacuum cleaner', fallbackCategoryId: '1678' },
  'coffee machine': { repairMonitorProduct: 'Coffee maker', fallbackCategoryId: '1678' },
  'coffee maker': { repairMonitorProduct: 'Coffee maker', fallbackCategoryId: '1678' },
  'iron / steam iron': { repairMonitorProduct: 'Steam iron / Steam ironing station', fallbackCategoryId: '1678' },
  'steam iron': { repairMonitorProduct: 'Steam iron / Steam ironing station', fallbackCategoryId: '1678' },
  'iron': { repairMonitorProduct: 'Iron', fallbackCategoryId: '1678' },
  'hair dryer': { repairMonitorProduct: 'Hair dryer', fallbackCategoryId: '1678' },
  'hairdryer': { repairMonitorProduct: 'Hair dryer', fallbackCategoryId: '1678' },
  'hair straighteners': { repairMonitorProduct: 'Hair straightener', fallbackCategoryId: '1678' },
  'lamp': { repairMonitorProduct: 'Lamp', fallbackCategoryId: '1678' },
  'radio': { repairMonitorProduct: 'Radio', fallbackCategoryId: '1689' },
  'sewing machine': { repairMonitorProduct: 'Sewing machine', fallbackCategoryId: '1678' },
  'food processor': { repairMonitorProduct: 'Food processor', fallbackCategoryId: '1678' },
  'blender': { repairMonitorProduct: 'Blender', fallbackCategoryId: '1678' },
  'stand mixer': { repairMonitorProduct: 'Food mixer', fallbackCategoryId: '1678' },
  'microwave': { repairMonitorProduct: 'Microwave', fallbackCategoryId: '1678' },
  'air fryer': { repairMonitorProduct: 'Air fryer', fallbackCategoryId: '1678' },
  'slow cooker': { repairMonitorProduct: 'Slow cooker', fallbackCategoryId: '1678' },
  'bread maker': { repairMonitorProduct: 'Bread maker', fallbackCategoryId: '1678' },
  'fan': { repairMonitorProduct: 'Fan', fallbackCategoryId: '1678' },
  'heater': { repairMonitorProduct: 'Heater', fallbackCategoryId: '1678' },
  'dehumidifier': { repairMonitorProduct: 'Dehumidifier', fallbackCategoryId: '1678' },
  'cd player': { repairMonitorProduct: 'CD player', fallbackCategoryId: '1689' },
  'record player': { repairMonitorProduct: 'Record player / Turntable', fallbackCategoryId: '1689' },
  'hi-fi / amplifier': { repairMonitorProduct: 'Tuner / amplifier / receiver', fallbackCategoryId: '1689' },
  'cassette player': { repairMonitorProduct: 'Cassette player / recorder', fallbackCategoryId: '1689' },
  'television': { repairMonitorProduct: 'Television', fallbackCategoryId: '1689' },
  'printer': { repairMonitorProduct: 'Printer', fallbackCategoryId: '1677' },
  'paper shredder': { repairMonitorProduct: 'Paper shredder', fallbackCategoryId: '1677' },
  'lawn mower': { repairMonitorProduct: 'Lawn mower', fallbackCategoryId: '1690' },
  'hedge trimmer': { repairMonitorProduct: 'Hedge trimmer', fallbackCategoryId: '1690' },
  'pressure washer': { repairMonitorProduct: 'High pressure cleaner', fallbackCategoryId: '1690' },
  'power drill': { repairMonitorProduct: 'Drill', fallbackCategoryId: '1690' },
  'extension lead': { repairMonitorProduct: 'Extension cord', fallbackCategoryId: '1678' },

  // Battery / USB / Low-Voltage Devices
  'laptop': { repairMonitorProduct: 'Laptop', fallbackCategoryId: '1677' },
  'mobile phone': { repairMonitorProduct: 'Smartphone', fallbackCategoryId: '1677' },
  'smartphone': { repairMonitorProduct: 'Smartphone', fallbackCategoryId: '1677' },
  'tablet': { repairMonitorProduct: 'Tablet', fallbackCategoryId: '1677' },
  'cordless vacuum': { repairMonitorProduct: 'Handheld vacuum cleaner', fallbackCategoryId: '1678' },
  'headphones': { repairMonitorProduct: 'Headphones', fallbackCategoryId: '1689' },
  'bluetooth speaker': { repairMonitorProduct: 'Speaker', fallbackCategoryId: '1689' },
  'portable radio': { repairMonitorProduct: 'Radio', fallbackCategoryId: '1689' },
  'digital camera': { repairMonitorProduct: 'Photo camera', fallbackCategoryId: '1689' },
  'battery clock': { repairMonitorProduct: 'Clock', fallbackCategoryId: '18706' },
  'quartz watch': { repairMonitorProduct: 'Watch', fallbackCategoryId: '18706' },
  'electric toothbrush': { repairMonitorProduct: 'Electric toothbrush', fallbackCategoryId: '1678' },
  'torch': { repairMonitorProduct: 'Flashlight / electric torch', fallbackCategoryId: '1678' },
  'remote control': { repairMonitorProduct: 'Remote control', fallbackCategoryId: '1689' },
  'electric bike': { repairMonitorProduct: 'Electric bicycle', fallbackCategoryId: '1679' },
  'electric scooter': { repairMonitorProduct: 'Electric scooter', fallbackCategoryId: '1685' },

  // Mechanical Items, Clocks, Bikes & Tools
  'bicycle': { repairMonitorProduct: 'Bicycle', fallbackCategoryId: '1679' },
  'petrol-driven item': { repairMonitorProduct: 'Garden tool', fallbackCategoryId: '1691' },
  'mechanical clock': { repairMonitorProduct: 'Clock', fallbackCategoryId: '18706' },
  'mechanical watch': { repairMonitorProduct: 'Watch', fallbackCategoryId: '18706' },
  'secateurs': { repairMonitorProduct: 'Pruning shears / Garden shears / Secateurs', fallbackCategoryId: '1691' },
  'knife / scissors': { repairMonitorProduct: 'Scissors', fallbackCategoryId: '1691' },
  'pram / pushchair': { repairMonitorProduct: 'Stroller / Push chair / Buggy', fallbackCategoryId: '5343' },
  'suitcase': { repairMonitorProduct: 'Suitcase', fallbackCategoryId: '1685' },
  'umbrella': { repairMonitorProduct: 'Umbrella', fallbackCategoryId: '1685' },
  'spectacles / glasses': { repairMonitorProduct: 'Glasses', fallbackCategoryId: '1685' },
  'walking frame': { repairMonitorProduct: 'Rollator / Mobility walker', fallbackCategoryId: '1685' },

  // Textiles, Clothing & Bags
  'coat / jacket': { repairMonitorProduct: 'Coat / Jacket', fallbackCategoryId: '1684' },
  'trousers / jeans': { repairMonitorProduct: 'Trousers / pants', fallbackCategoryId: '1684' },
  'jumper / sweater': { repairMonitorProduct: 'Sweater / Pullover / Jumper', fallbackCategoryId: '1684' },
  'dress / skirt': { repairMonitorProduct: 'Dress', fallbackCategoryId: '1684' },
  'shirt / top': { repairMonitorProduct: 'Shirt / Blouse', fallbackCategoryId: '1684' },
  'backpack / rucksack': { repairMonitorProduct: 'Backpack', fallbackCategoryId: '1684' },
  'handbag / bag': { repairMonitorProduct: 'Bag', fallbackCategoryId: '1684' },
  'cushion / curtain': { repairMonitorProduct: 'Pillow / Cushion', fallbackCategoryId: '1684' },

  // Woodwork & Furniture
  'chair / stool': { repairMonitorProduct: 'Chair', fallbackCategoryId: '1683' },
  'small table': { repairMonitorProduct: 'Table', fallbackCategoryId: '1683' },
  'wooden box / drawer': { repairMonitorProduct: 'Cabinet / Cupboard', fallbackCategoryId: '1683' },
  'picture frame': { repairMonitorProduct: 'Picture frame', fallbackCategoryId: '1683' },

  // Toys & Games
  'electronic toy': { repairMonitorProduct: 'Toy', fallbackCategoryId: '1692' },
  'soft toy / teddy bear': { repairMonitorProduct: 'Cuddly toy / Stuffed toy / Plushie / Soft toy', fallbackCategoryId: '1693' },
  'doll / action figure': { repairMonitorProduct: 'Doll', fallbackCategoryId: '1693' },
  'wooden toy / board game': { repairMonitorProduct: 'Game', fallbackCategoryId: '1693' },

  // Other / Miscellaneous
  'ceramic / ornament': { repairMonitorProduct: 'Ceramics / glass object', fallbackCategoryId: '1685' },
  'jewellery': { repairMonitorProduct: 'Jewelry', fallbackCategoryId: '18707' },
};

/**
 * Common household brands (sorted longest-first at runtime) used as a fallback
 * when splitting legacy `brandModel` strings that lack an explicit `" - "` separator.
 */
const KNOWN_HOUSEHOLD_BRANDS: readonly string[] = [
  'Morphy Richards',
  'Russell Hobbs',
  'Black & Decker',
  'Black+Decker',
  'Spear & Jackson',
  'Andrew James',
  'John Lewis',
  'Marks & Spencer',
  'Roberts Radio',
  'Pure Digital',
  'DeLonghi',
  'De\'Longhi',
  'Nespresso',
  'Panasonic',
  'SilverCrest',
  'Dualit',
  'Dyson',
  'Philips',
  'Bosch',
  'Kenwood',
  'Breville',
  'Tefal',
  'Shark',
  'Miele',
  'Makita',
  'DeWalt',
  'Flymo',
  'Ryobi',
  'Karcher',
  'Kärcher',
  'Hoover',
  'Numatic',
  'Henry',
  'Vax',
  'Sony',
  'Samsung',
  'Apple',
  'Lenovo',
  'Brother',
  'Singer',
  'Janome',
  'Casio',
  'Seiko',
  'Bush',
  'Alba',
  'Goodmans',
  'Beko',
  'Braun',
  'Remington',
  'BaByliss',
  'GHD',
  'Kruger',
  'Krups',
  'Magimix',
  'KitchenAid',
  'Smeg',
  'IKEA',
  'HP',
  'LG',
  'JVC',
  'BOSE',
  'Bose',
];

const PLACEHOLDER_UNKNOWN_BRANDS: ReadonlySet<string> = new Set([
  '',
  'unknown',
  'unknown/n.a.',
  'n/a',
  'na',
  'none',
  'no brand',
  'unbranded',
  'generic',
  'homemade',
  '?',
  '-',
]);

/**
 * Minimal structural input shape representing a `RepairItem` so this module
 * works identically in both frontend and Cloud Functions without cross-root imports.
 */
export interface RepairItemLike {
  id: string;
  cardNumber?: number | null;
  status: string;
  item: {
    category: string;
    brandModel: string;
    itemType?: string;
    brand?: string;
    model?: string;
    faultDescription: string;
    powerType: string;
  };
  patInitial?: {
    testerName?: string;
    outcome?: string;
    cautionNotes?: string;
  };
  repair?: {
    fixerName?: string;
    diagnosis?: string;
    repairNotes?: string;
    partsUsed?: string;
    outcome?: string;
    unfixableReasonId?: string;
    repairabilityScore?: number;
  };
  wasTakenHome?: boolean;
  takenHome?: {
    fixerName?: string;
    resolvedAt?: number;
    finalOutcome?: string;
    unfixableReasonId?: string;
    repairabilityScore?: number;
  };
}

export interface AutocompleteSuggestionOption {
  value: string;
  label: string;
}

export interface ExtractedItemFields {
  rawItemType: string;
  canonicalProductQuery: string;
  rawBrand: string;
  rawModel: string;
}

/**
 * Normalises a brand string, returning `""` if it represents an unknown/blank placeholder.
 */
export function normalizeBrandInput(rawBrand?: string | null): string {
  const trimmed = (rawBrand ?? '').trim();
  if (PLACEHOLDER_UNKNOWN_BRANDS.has(trimmed.toLowerCase())) {
    return '';
  }
  return trimmed;
}

/**
 * Maps an item type string to RepairMonitor's canonical English `kind_product`
 * search query if it matches our curated catalogue, otherwise returns the trimmed string.
 */
export function mapToCanonicalRepairMonitorProductQuery(rawItemType: string): string {
  const clean = (rawItemType || '').trim();
  const mapped = CANONICAL_PRODUCT_MAP[clean.toLowerCase()];
  return mapped ? mapped.repairMonitorProduct : clean;
}

/**
 * Extracts separate `{ rawItemType, canonicalProductQuery, rawBrand, rawModel }` fields
 * from a `RepairItem.item`, preferring structured `itemType`/`brand`/`model` fields when
 * persisted at registration and falling back to heuristic splitting of `brandModel`
 * for legacy or historical CSV-ingested records.
 */
export function extractStructuredItemFields(item: RepairItemLike['item']): ExtractedItemFields {
  const explicitType = (item.itemType ?? '').trim();
  const explicitBrand = normalizeBrandInput(item.brand);
  const explicitModel = (item.model ?? '').trim();

  if (explicitType) {
    return {
      rawItemType: explicitType,
      canonicalProductQuery: mapToCanonicalRepairMonitorProductQuery(explicitType),
      rawBrand: explicitBrand,
      rawModel: explicitModel,
    };
  }

  const brandModel = (item.brandModel ?? '').trim();
  if (!brandModel) {
    const fallbackType = defaultProductTypeForCategory(item.category);
    return {
      rawItemType: fallbackType,
      canonicalProductQuery: mapToCanonicalRepairMonitorProductQuery(fallbackType),
      rawBrand: explicitBrand,
      rawModel: explicitModel,
    };
  }

  // 1. Historical CSV ingest format: "${canonicalBrand} - ${cleanItemType}"
  const dashIndex = brandModel.indexOf(' - ');
  if (dashIndex > 0) {
    const leftBrand = normalizeBrandInput(brandModel.slice(0, dashIndex));
    const rightType = brandModel.slice(dashIndex + 3).trim();
    if (rightType) {
      return {
        rawItemType: rightType,
        canonicalProductQuery: mapToCanonicalRepairMonitorProductQuery(rightType),
        rawBrand: explicitBrand || leftBrand,
        rawModel: explicitModel,
      };
    }
  }

  // 2. Match known product type suffixes/phrases and known household brand prefixes
  let remaining = brandModel;
  let detectedBrand = explicitBrand;

  if (!detectedBrand) {
    const sortedBrands = [...KNOWN_HOUSEHOLD_BRANDS].sort((a, b) => b.length - a.length);
    for (const candidateBrand of sortedBrands) {
      const lowerRemaining = remaining.toLowerCase();
      const lowerBrand = candidateBrand.toLowerCase();
      if (lowerRemaining === lowerBrand) {
        detectedBrand = candidateBrand;
        remaining = '';
        break;
      }
      if (lowerRemaining.startsWith(`${lowerBrand} `)) {
        detectedBrand = candidateBrand;
        remaining = remaining.slice(candidateBrand.length).trim();
        break;
      }
    }
  }

  // Check whether the trailing words of `remaining` match a known catalogue item type
  const knownTypeKeys = Object.keys(CANONICAL_PRODUCT_MAP).sort((a, b) => b.length - a.length);
  const lowerRem = remaining.toLowerCase();
  for (const typeKey of knownTypeKeys) {
    if (lowerRem === typeKey) {
      return {
        rawItemType: remaining,
        canonicalProductQuery: CANONICAL_PRODUCT_MAP[typeKey].repairMonitorProduct,
        rawBrand: detectedBrand,
        rawModel: explicitModel,
      };
    }
    if (lowerRem.endsWith(` ${typeKey}`)) {
      const cutIdx = remaining.length - typeKey.length;
      const middleModel = remaining.slice(0, cutIdx).trim();
      const matchedType = remaining.slice(cutIdx).trim();
      return {
        rawItemType: matchedType,
        canonicalProductQuery: CANONICAL_PRODUCT_MAP[typeKey].repairMonitorProduct,
        rawBrand: detectedBrand,
        rawModel: explicitModel || middleModel,
      };
    }
  }

  // 3. Fallback: treat the remaining text (or full brandModel) as the product type
  const finalType = remaining || defaultProductTypeForCategory(item.category);
  return {
    rawItemType: finalType,
    canonicalProductQuery: mapToCanonicalRepairMonitorProductQuery(finalType),
    rawBrand: detectedBrand,
    rawModel: explicitModel,
  };
}

function defaultProductTypeForCategory(category: string): string {
  switch ((category || '').toUpperCase().trim()) {
    case 'TEXTILES':
      return 'Clothing';
    case 'WOODWORK':
      return 'Furniture';
    case 'TOY':
      return 'Toy';
    case 'MECHANICAL':
      return 'Mechanical item';
    case 'ELECTRICAL':
      return 'Electrical appliance';
    default:
      return 'Household item';
  }
}

/**
 * Matches a candidate product string against options returned by RepairMonitor's
 * `/en/kind_product_autocomplete/...` endpoint.
 *
 * Supports exact case-insensitive matches as well as slash-delimited synonym matches
 * (e.g. `"Secateurs"` matching `"Pruning shears / Garden shears / Secateurs"`).
 */
export function matchProductAutocompleteOption(
  queryText: string,
  options: ReadonlyArray<AutocompleteSuggestionOption>
): string | null {
  const cleanQuery = (queryText || '').trim().toLowerCase();
  if (!cleanQuery) return null;

  const realOptions = options.filter(
    (opt) => opt.value && opt.value !== REPAIR_MONITOR_ADD_NEW_PRODUCT
  );

  // 1. Exact case-insensitive match on full option value
  for (const opt of realOptions) {
    if (opt.value.trim().toLowerCase() === cleanQuery) {
      return opt.value.trim();
    }
  }

  // 2. Exact match on any slash-delimited synonym inside the option value
  for (const opt of realOptions) {
    const parts = opt.value
      .split('/')
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    if (parts.includes(cleanQuery)) {
      return opt.value.trim();
    }
  }

  return null;
}

/**
 * Matches a candidate brand string against options returned by RepairMonitor's
 * `/en/brand_autocomplete/...` endpoint, ignoring control options (`"Add new brand"`
 * and `"Unknown/n.a."`).
 */
export function matchBrandAutocompleteOption(
  brandText: string,
  options: ReadonlyArray<AutocompleteSuggestionOption>
): string | null {
  const cleanBrand = normalizeBrandInput(brandText).toLowerCase();
  if (!cleanBrand) return null;

  for (const opt of options) {
    const val = (opt.value || '').trim();
    if (
      !val ||
      val === REPAIR_MONITOR_ADD_NEW_BRAND ||
      val === REPAIR_MONITOR_UNKNOWN_BRAND
    ) {
      continue;
    }
    if (val.toLowerCase() === cleanBrand) {
      return val;
    }
  }

  return null;
}

/**
 * Deterministically maps an app `(category, powerType, itemType)` tuple to one of
 * RepairMonitor's 14 `field_categorie` taxonomy IDs when no server-side `field_category`
 * is available (e.g. when `"Add new product"` is used).
 */
export function resolveFallbackRepairMonitorCategory(params: {
  category: string;
  powerType: string;
  itemType: string;
}): RepairMonitorCategoryId {
  const rawType = (params.itemType || '').trim().toLowerCase();
  const mapped = CANONICAL_PRODUCT_MAP[rawType];
  if (mapped) {
    return mapped.fallbackCategoryId;
  }

  const cat = (params.category || '').toUpperCase().trim();
  const power = (params.powerType || '').toUpperCase().trim();
  const isPowered = power === 'MAINS_240V' || power === 'BATTERY_LOW_VOLTAGE';

  // Keyword refinements across multi-domain categories
  if (/\b(e-?bike|electric bike|electric bicycle|bicycle|mountain bike|road bike|folding bike)\b/i.test(rawType)) {
    return '1679'; // Bicycles
  }
  if (/\b(clock|watch|alarm)\b/i.test(rawType)) {
    return '18706'; // Clocks / alarm clocks
  }
  if (/\b(jewel|necklace|bracelet|earring|brooch|ring)\b/i.test(rawType)) {
    return '18707'; // Jewelry
  }

  switch (cat) {
    case 'TEXTILES':
      return '1684'; // Textile
    case 'WOODWORK':
      return '1683'; // Furniture
    case 'TOY':
      return isPowered ? '1692' : '1693'; // Toys electric vs Toys non-electric
    case 'ELECTRICAL': {
      if (/\b(laptop|notebook|macbook|chromebook|phone|smartphone|iphone|tablet|ipad|kindle|printer|scanner|computer|pc|keyboard|mouse|router)\b/i.test(rawType)) {
        return '1677'; // Computer equipment / phones
      }
      if (/\b(tv|television|monitor|radio|speaker|headphone|earphone|earbud|cd|dvd|cassette|turntable|record player|hi-?fi|amplifier|camera|camcorder|projector)\b/i.test(rawType)) {
        return '1689'; // Display and sound equipment
      }
      if (/\b(drill|sander|saw|jigsaw|grinder|mower|lawnmower|trimmer|strimmer|blower|pressure washer|soldering|welder)\b/i.test(rawType)) {
        return '1690'; // Tools electric
      }
      return '1678'; // Household appliances electric
    }
    case 'MECHANICAL': {
      if (/\b(secateurs|shears|loppers|pruner|knife|scissors|saw|axe|chisel|spanner|wrench|pliers|screwdriver|tool)\b/i.test(rawType)) {
        return '1691'; // Tools non-electric
      }
      return '5343'; // Household appliances non-electric
    }
    default:
      return '1685'; // Other
  }
}

export type ItemSyncEligibilityResult =
  | { eligibility: 'SKIPPED_TEST_SESSION' }
  | { eligibility: 'DEFERRED_TAKEN_HOME' }
  | { eligibility: 'SKIPPED_UNASSESSED' }
  | {
      eligibility: 'ELIGIBLE';
      repairedValue: RepairMonitorRepairedValue;
      repairerName: string;
      defectFound: string;
      solutionText: string;
      adviceText: string;
      unfixableReasonId?: RepairMonitorFailedReasonId;
      repairabilityScore?: number;
    };

/**
 * Classifies whether a `RepairItem` is eligible for RepairMonitor submission and
 * extracts its normalised repair outcome, notes, and optional Right-to-Repair fields.
 */
export function classifyRepairItemForRepairMonitor(
  item: RepairItemLike,
  isTestSession = false
): ItemSyncEligibilityResult {
  if (isTestSession) {
    return { eligibility: 'SKIPPED_TEST_SESSION' };
  }

  // Defer unresolved TAKEN_HOME items until an organiser records the final outcome
  const isUnresolvedTakenHome =
    item.status === 'TAKEN_HOME' ||
    (item.status !== 'COMPLETED' && item.repair?.outcome === 'TAKEN_HOME');
  if (isUnresolvedTakenHome) {
    return { eligibility: 'DEFERRED_TAKEN_HOME' };
  }

  const effectiveOutcome =
    item.repair?.outcome && item.repair.outcome !== 'TAKEN_HOME'
      ? item.repair.outcome
      : item.takenHome?.finalOutcome;

  // Case A: Standard Fixer Station or resolved Taken Home outcome
  if (effectiveOutcome) {
    const repairerName = (item.repair?.fixerName || item.takenHome?.fixerName || '').trim();
    const diagnosis = (item.repair?.diagnosis || '').trim();
    const repairNotes = (item.repair?.repairNotes || '').trim();
    const partsUsed = (item.repair?.partsUsed || '').trim();
    const rawReason = item.repair?.unfixableReasonId || item.takenHome?.unfixableReasonId;
    const unfixableReasonId =
      rawReason && VALID_REPAIR_FAILED_REASON_IDS.has(rawReason)
        ? (rawReason as RepairMonitorFailedReasonId)
        : undefined;
    const rawScore = item.repair?.repairabilityScore ?? item.takenHome?.repairabilityScore;
    const repairabilityScore =
      typeof rawScore === 'number' && Number.isInteger(rawScore) && rawScore >= 1 && rawScore <= 10
        ? rawScore
        : undefined;

    const actionWithParts = [
      repairNotes,
      partsUsed ? `Parts used: ${partsUsed}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    if (effectiveOutcome === 'FIXED') {
      return {
        eligibility: 'ELIGIBLE',
        repairedValue: 'yes',
        repairerName,
        defectFound: diagnosis,
        solutionText: actionWithParts,
        adviceText: '',
        repairabilityScore,
      };
    }

    if (effectiveOutcome === 'PARTIAL' || effectiveOutcome === 'ADVICE_GIVEN') {
      return {
        eligibility: 'ELIGIBLE',
        repairedValue: 'half',
        repairerName,
        defectFound: diagnosis,
        solutionText: '',
        adviceText: actionWithParts,
        repairabilityScore,
      };
    }

    if (effectiveOutcome === 'UNFIXABLE') {
      // Combine diagnosis and repairNotes into field_fault because field_solution is hidden when repaired === "no"
      const combinedFault = [diagnosis, actionWithParts].filter(Boolean).join('\n');
      return {
        eligibility: 'ELIGIBLE',
        repairedValue: 'no',
        repairerName,
        defectFound: combinedFault,
        solutionText: '',
        adviceText: '',
        unfixableReasonId,
        repairabilityScore,
      };
    }
  }

  // Case B: Quarantined at Pre-Repair PAT 1 (`DANGER_DO_NOT_ENERGIZE`) without reaching Fixer Station
  if (
    item.status === 'UNFIXABLE' &&
    item.patInitial?.outcome === 'DANGER_DO_NOT_ENERGIZE'
  ) {
    const patNotes = (item.patInitial.cautionNotes || '').trim();
    const defectFound = patNotes
      ? `Failed pre-repair PAT electrical safety inspection: ${patNotes}`
      : 'Failed pre-repair PAT electrical safety inspection (unsafe to energise).';
    return {
      eligibility: 'ELIGIBLE',
      repairedValue: 'no',
      repairerName: (item.patInitial.testerName || '').trim(),
      defectFound,
      solutionText: '',
      adviceText: '',
      unfixableReasonId: '23953', // No way to fix the product
    };
  }

  // Case C: Walk-away registration (`REGISTERED`, `WAITING_PAT1`, `WAITING_REPAIR`) with no assessment
  return { eligibility: 'SKIPPED_UNASSESSED' };
}

/**
 * Assigns deterministic positive integer reference numbers (`field_reference_number`)
 * to all repair items in a session. Uses `cardNumber` when positive; assigns fallback
 * sequence numbers (`>= 901` and above max card/existing numbers) for cardless legacy items.
 */
export function assignSessionReferenceNumbers(
  items: ReadonlyArray<Pick<RepairItemLike, 'id' | 'cardNumber'>>,
  existingRemoteReferenceNumbers: ReadonlySet<number> = new Set()
): Map<string, number> {
  const assigned = new Map<string, number>();
  const usedNumbers = new Set<number>(existingRemoteReferenceNumbers);

  let maxCard = 900;
  for (const num of existingRemoteReferenceNumbers) {
    if (Number.isInteger(num) && num > maxCard) {
      maxCard = num;
    }
  }

  // Pass 1: Honour explicit positive integer physical card numbers
  for (const item of items) {
    const card = item.cardNumber;
    if (typeof card === 'number' && Number.isInteger(card) && card >= 1) {
      assigned.set(item.id, card);
      usedNumbers.add(card);
      if (card > maxCard) {
        maxCard = card;
      }
    }
  }

  // Pass 2: Deterministically allocate fallback numbers (901+) for cardless items sorted by ID
  const cardless = items
    .filter((item) => !assigned.has(item.id))
    .sort((a, b) => a.id.localeCompare(b.id));

  let nextFallback = maxCard + 1;
  for (const item of cardless) {
    while (usedNumbers.has(nextFallback)) {
      nextFallback++;
    }
    assigned.set(item.id, nextFallback);
    usedNumbers.add(nextFallback);
    nextFallback++;
  }

  return assigned;
}

/**
 * Truncates a string to `maxLength` characters cleanly on a word boundary when possible.
 */
export function truncateTextCleanly(text: string, maxLength: number): string {
  const trimmed = (text || '').trim();
  if (trimmed.length <= maxLength) {
    return trimmed;
  }
  if (maxLength <= 1) {
    return trimmed.slice(0, maxLength);
  }
  const slice = trimmed.slice(0, maxLength - 1);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace >= Math.floor(maxLength * 0.6)) {
    return `${slice.slice(0, lastSpace).trimEnd()}…`;
  }
  return `${slice.trimEnd()}…`;
}

/**
 * Exact key-value form fields posted to `POST /en/node/add/repair` (`node_repair_form`).
 */
export interface RepairMonitorFormFields {
  'field_repair_date[0][value]': string;
  'field_reference_number[0][value]': string;
  'field_kind_product[0][target_id]': string;
  'field_kind_product[0][autocomplete_fill_field]': string;
  'field_kind_product[0][kp_other]': string;
  field_categorie: string;
  'field_brand[0][target_id]': string;
  'field_brand[0][autocomplete_fill_field]': string;
  'field_brand[0][other]': string;
  'field_product_buildyear[0][value]': string;
  'field_model[0][target_id]': string;
  'field_cause_of_fault[0][value]': string;
  'field_repairer[0][target_id]': string;
  'field_fault[0][value]': string;
  field_product_repaired: string;
  'field_solution[0][value]': string;
  field_repair_failed: string;
  'field_advice[0][value]': string;
  field_repairability?: string;
  field_repair_information?: string;
  field_repair_information_resourc?: string;
  'field_repair_source[0][value]': string;
  'field_hint[0][value]': string;
  op: 'Save draft' | 'Complete repair';
}

export interface BuildRepairMonitorPayloadParams {
  sessionDate: string; // YYYY-MM-DD
  referenceNumber: number;
  matchedProductTerm: string | null; // Non-null when matched in kind_product_autocomplete
  customProductName: string; // Used in kp_other when matchedProductTerm is null
  categoryId: string; // One of the 14 valid category IDs
  matchedBrandTerm: string | null; // Non-null when matched in brand_autocomplete
  customBrandName: string; // Used in other when matchedBrandTerm is null (or "" for Unknown/n.a.)
  modelName?: string;
  buildYear?: number | null;
  customerFaultDescription?: string;
  repairerName?: string;
  defectFound?: string;
  repairedValue: RepairMonitorRepairedValue;
  solutionText?: string;
  adviceText?: string;
  unfixableReasonId?: string;
  repairabilityScore?: number | null;
  repairInformation?: 'yes' | 'no' | 'unknown' | null;
  repairInformationSourceType?: 'supplier' | 'user' | null;
  repairInformationUrl?: string;
  hintText?: string;
  submissionMode: 'DRY_RUN' | 'SAVE_DRAFT' | 'COMPLETE_REPAIR';
}

export interface FormValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates raw `RepairMonitorFormFields` against 100% of the client-side rules
 * in `repair-form.html`, `repairmonitor.js`, HTML5 input attributes, and `data-drupal-states`.
 */
export function validateRepairMonitorFormFields(
  fields: RepairMonitorFormFields
): FormValidationResult {
  const errors: string[] = [];

  // 1. Date of repair (`required`, ISO YYYY-MM-DD)
  const dateVal = fields['field_repair_date[0][value]'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
    errors.push('Date of repair must be in YYYY-MM-DD format.');
  } else {
    const parsedDate = new Date(`${dateVal}T00:00:00Z`);
    if (
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== dateVal
    ) {
      errors.push(`Date of repair "${dateVal}" is not a valid calendar date.`);
    }
  }

  // 2. Reference number (`required`, integer step="1", >= 1)
  const refStr = fields['field_reference_number[0][value]'];
  if (!/^\d+$/.test(refStr) || Number(refStr) < 1) {
    errors.push('Reference number must be a positive integer (>= 1).');
  }

  // 3. Kind of product (`form-label-required`, `repairmonitor.js` mirror, `kp_other` drupal.states)
  const kpTarget = fields['field_kind_product[0][target_id]'];
  const kpFill = fields['field_kind_product[0][autocomplete_fill_field]'];
  const kpOther = fields['field_kind_product[0][kp_other]'];

  if (!kpTarget.trim()) {
    errors.push('Kind of product is required.');
  } else if (kpTarget.length > MAX_AUTOCOMPLETE_TARGET_LENGTH) {
    errors.push(`Kind of product exceeds ${MAX_AUTOCOMPLETE_TARGET_LENGTH} characters.`);
  }
  if (kpFill.length > MAX_OTHER_TERM_LENGTH) {
    errors.push(`Product autocomplete fill field exceeds ${MAX_OTHER_TERM_LENGTH} characters.`);
  }
  if (kpTarget === REPAIR_MONITOR_ADD_NEW_PRODUCT) {
    if (kpFill !== REPAIR_MONITOR_ADD_NEW_PRODUCT) {
      errors.push('Product autocomplete_fill_field must equal "Add new product" when adding a new product.');
    }
    if (!kpOther.trim()) {
      errors.push('Add new product (kp_other) is required when Kind of product is "Add new product".');
    } else if (kpOther.length > MAX_OTHER_TERM_LENGTH) {
      errors.push(`Add new product (kp_other) exceeds ${MAX_OTHER_TERM_LENGTH} characters.`);
    }
  } else if (kpOther !== '') {
    errors.push('kp_other must be empty when an existing Kind of product is selected.');
  }

  // 4. Category (`form-label-required`, must be one of the 14 valid term IDs, not `_none`)
  if (!VALID_REPAIR_MONITOR_CATEGORY_IDS.has(fields.field_categorie)) {
    errors.push(`Category "${fields.field_categorie}" is not a valid RepairMonitor category ID.`);
  }

  // 5. Brand (`form-label-required`, `repairmonitor.js` mirror, `other` drupal.states)
  const brandTarget = fields['field_brand[0][target_id]'];
  const brandFill = fields['field_brand[0][autocomplete_fill_field]'];
  const brandOther = fields['field_brand[0][other]'];

  if (!brandTarget.trim()) {
    errors.push('Brand is required (use "Unknown/n.a." when unknown).');
  } else if (brandTarget.length > MAX_AUTOCOMPLETE_TARGET_LENGTH) {
    errors.push(`Brand exceeds ${MAX_AUTOCOMPLETE_TARGET_LENGTH} characters.`);
  }
  if (brandFill.length > MAX_OTHER_TERM_LENGTH) {
    errors.push(`Brand autocomplete fill field exceeds ${MAX_OTHER_TERM_LENGTH} characters.`);
  }
  if (brandTarget === REPAIR_MONITOR_ADD_NEW_BRAND) {
    if (brandFill !== REPAIR_MONITOR_ADD_NEW_BRAND) {
      errors.push('Brand autocomplete_fill_field must equal "Add new brand" when adding a new brand.');
    }
    if (!brandOther.trim()) {
      errors.push('Add new brand (other) is required when Brand is "Add new brand".');
    } else if (brandOther.length > MAX_OTHER_TERM_LENGTH) {
      errors.push(`Add new brand (other) exceeds ${MAX_OTHER_TERM_LENGTH} characters.`);
    }
  } else if (brandOther !== '') {
    errors.push('Brand other field must be empty when an existing Brand is selected.');
  }

  // 6. Optional Build Year (`min="1900" max="2100" step="1"`)
  const buildYearStr = fields['field_product_buildyear[0][value]'];
  if (buildYearStr !== '') {
    const yearNum = Number(buildYearStr);
    if (
      !/^\d{4}$/.test(buildYearStr) ||
      !Number.isInteger(yearNum) ||
      yearNum < MIN_PRODUCT_BUILD_YEAR ||
      yearNum > MAX_PRODUCT_BUILD_YEAR
    ) {
      errors.push(
        `Estimated year of production must be an integer between ${MIN_PRODUCT_BUILD_YEAR} and ${MAX_PRODUCT_BUILD_YEAR}.`
      );
    }
  }

  // 7. Optional Model, Cause of Fault (`maxlength="255"`), and Repairer (`maxlength="1024"`)
  if (fields['field_model[0][target_id]'].length > MAX_AUTOCOMPLETE_TARGET_LENGTH) {
    errors.push(`Model exceeds ${MAX_AUTOCOMPLETE_TARGET_LENGTH} characters.`);
  }
  if (fields['field_cause_of_fault[0][value]'].length > MAX_CAUSE_OF_FAULT_LENGTH) {
    errors.push(
      `Problem description + probable cause exceeds ${MAX_CAUSE_OF_FAULT_LENGTH} characters.`
    );
  }
  if (fields['field_repairer[0][target_id]'].length > MAX_AUTOCOMPLETE_TARGET_LENGTH) {
    errors.push(`Repairer exceeds ${MAX_AUTOCOMPLETE_TARGET_LENGTH} characters.`);
  }

  // 8. Repaired status (`form-span-required`: `yes` | `half` | `no`) + conditional `drupal.states`
  const repaired = fields.field_product_repaired;
  if (repaired !== 'yes' && repaired !== 'half' && repaired !== 'no') {
    errors.push('Has the product been repaired? must be "yes", "half", or "no".');
  } else {
    if (repaired === 'yes') {
      if (fields['field_advice[0][value]'] !== '') {
        errors.push('field_advice must be empty when product repaired is "yes".');
      }
      if (fields.field_repair_failed !== '_none') {
        errors.push('field_repair_failed must be "_none" when product repaired is "yes".');
      }
    } else if (repaired === 'half') {
      if (fields['field_solution[0][value]'] !== '') {
        errors.push('field_solution must be empty when product repaired is "half".');
      }
      if (fields.field_repair_failed !== '_none') {
        errors.push('field_repair_failed must be "_none" when product repaired is "half".');
      }
    } else if (repaired === 'no') {
      if (fields['field_solution[0][value]'] !== '') {
        errors.push('field_solution must be empty when product repaired is "no".');
      }
      if (fields['field_advice[0][value]'] !== '') {
        errors.push('field_advice must be empty when product repaired is "no".');
      }
      if (
        fields.field_repair_failed !== '_none' &&
        !VALID_REPAIR_FAILED_REASON_IDS.has(fields.field_repair_failed)
      ) {
        errors.push(`Invalid field_repair_failed reason ID "${fields.field_repair_failed}".`);
      }
    }
  }

  // 9. Optional Reparability (`"1"`..`"10"`)
  if (fields.field_repairability !== undefined) {
    const score = Number(fields.field_repairability);
    if (!Number.isInteger(score) || score < 1 || score > 10 || String(score) !== fields.field_repairability) {
      errors.push('Reparability must be an integer string from "1" to "10".');
    }
  }

  // 10. Optional Repair Information & conditional source fields (`drupal.states`)
  if (fields.field_repair_information !== undefined) {
    if (
      fields.field_repair_information !== 'yes' &&
      fields.field_repair_information !== 'no' &&
      fields.field_repair_information !== 'unknown'
    ) {
      errors.push('field_repair_information must be "yes", "no", or "unknown".');
    }
  }
  if (fields.field_repair_information !== 'yes') {
    if (fields.field_repair_information_resourc !== undefined) {
      errors.push('field_repair_information_resourc is only valid when field_repair_information is "yes".');
    }
    if (fields['field_repair_source[0][value]'] !== '') {
      errors.push('field_repair_source must be empty unless field_repair_information is "yes".');
    }
  } else if (
    fields.field_repair_information_resourc !== undefined &&
    fields.field_repair_information_resourc !== 'supplier' &&
    fields.field_repair_information_resourc !== 'user'
  ) {
    errors.push('field_repair_information_resourc must be "supplier" or "user".');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Constructs a normalised `RepairMonitorFormFields` payload (replicating `repairmonitor.js`
 * `autocompleteclose` behaviour and safe 255-character overflow preservation) and runs
 * full client-side validation on the resulting payload.
 */
export function buildAndValidateRepairMonitorFormPayload(
  params: BuildRepairMonitorPayloadParams
): {
  fields: RepairMonitorFormFields;
  validation: FormValidationResult;
} {
  // 1. Kind of product + hidden autocomplete_fill_field + conditional kp_other
  let kpTarget: string;
  let kpFill: string;
  let kpOther: string;

  if (params.matchedProductTerm && params.matchedProductTerm.trim()) {
    kpTarget = params.matchedProductTerm.trim().slice(0, MAX_AUTOCOMPLETE_TARGET_LENGTH);
    kpFill = kpTarget.slice(0, MAX_OTHER_TERM_LENGTH);
    kpOther = '';
  } else {
    kpTarget = REPAIR_MONITOR_ADD_NEW_PRODUCT;
    kpFill = REPAIR_MONITOR_ADD_NEW_PRODUCT;
    kpOther = truncateTextCleanly(params.customProductName, MAX_OTHER_TERM_LENGTH);
  }

  // 2. Brand + hidden autocomplete_fill_field + conditional other (defaulting blank to "Unknown/n.a.")
  let brandTarget: string;
  let brandFill: string;
  let brandOther: string;
  const normalizedCustomBrand = normalizeBrandInput(params.customBrandName);

  if (params.matchedBrandTerm && params.matchedBrandTerm.trim()) {
    brandTarget = params.matchedBrandTerm.trim().slice(0, MAX_AUTOCOMPLETE_TARGET_LENGTH);
    brandFill = brandTarget.slice(0, MAX_OTHER_TERM_LENGTH);
    brandOther = '';
  } else if (!normalizedCustomBrand) {
    brandTarget = REPAIR_MONITOR_UNKNOWN_BRAND;
    brandFill = REPAIR_MONITOR_UNKNOWN_BRAND;
    brandOther = '';
  } else {
    brandTarget = REPAIR_MONITOR_ADD_NEW_BRAND;
    brandFill = REPAIR_MONITOR_ADD_NEW_BRAND;
    brandOther = truncateTextCleanly(normalizedCustomBrand, MAX_OTHER_TERM_LENGTH);
  }

  // 3. Handle 255-character cap on `field_cause_of_fault` without losing visitor description
  const rawCause = (params.customerFaultDescription ?? '').trim();
  const rawDefect = (params.defectFound ?? '').trim();
  let causeOfFault = rawCause;
  let defectFound = rawDefect;

  if (rawCause.length > MAX_CAUSE_OF_FAULT_LENGTH) {
    causeOfFault = truncateTextCleanly(rawCause, MAX_CAUSE_OF_FAULT_LENGTH);
    if (!rawDefect.includes(rawCause)) {
      defectFound = [
        `Full customer problem description: ${rawCause}`,
        rawDefect,
      ]
        .filter(Boolean)
        .join('\n\n');
    }
  }

  // 4. Conditional outcome fields (`yes` / `half` / `no`)
  const repairedValue = params.repairedValue;
  const solutionVal = repairedValue === 'yes' ? (params.solutionText ?? '').trim() : '';
  const adviceVal = repairedValue === 'half' ? (params.adviceText ?? '').trim() : '';
  const failedVal =
    repairedValue === 'no' &&
    params.unfixableReasonId &&
    VALID_REPAIR_FAILED_REASON_IDS.has(params.unfixableReasonId)
      ? params.unfixableReasonId
      : '_none';

  const op: 'Save draft' | 'Complete repair' =
    params.submissionMode === 'SAVE_DRAFT' ? 'Save draft' : 'Complete repair';

  const fields: RepairMonitorFormFields = {
    'field_repair_date[0][value]': (params.sessionDate || '').trim(),
    'field_reference_number[0][value]': String(params.referenceNumber),
    'field_kind_product[0][target_id]': kpTarget,
    'field_kind_product[0][autocomplete_fill_field]': kpFill,
    'field_kind_product[0][kp_other]': kpOther,
    field_categorie: (params.categoryId || '').trim(),
    'field_brand[0][target_id]': brandTarget,
    'field_brand[0][autocomplete_fill_field]': brandFill,
    'field_brand[0][other]': brandOther,
    'field_product_buildyear[0][value]':
      params.buildYear != null ? String(params.buildYear) : '',
    'field_model[0][target_id]': truncateTextCleanly(
      params.modelName ?? '',
      MAX_AUTOCOMPLETE_TARGET_LENGTH
    ),
    'field_cause_of_fault[0][value]': causeOfFault,
    'field_repairer[0][target_id]': truncateTextCleanly(
      params.repairerName ?? '',
      MAX_AUTOCOMPLETE_TARGET_LENGTH
    ),
    'field_fault[0][value]': defectFound,
    field_product_repaired: repairedValue,
    'field_solution[0][value]': solutionVal,
    field_repair_failed: failedVal,
    'field_advice[0][value]': adviceVal,
    'field_repair_source[0][value]':
      params.repairInformation === 'yes'
        ? (params.repairInformationUrl ?? '').trim()
        : '',
    'field_hint[0][value]': (params.hintText ?? '').trim(),
    op,
  };

  if (params.repairabilityScore != null) {
    fields.field_repairability = String(params.repairabilityScore);
  }
  if (params.repairInformation) {
    fields.field_repair_information = params.repairInformation;
    if (
      params.repairInformation === 'yes' &&
      params.repairInformationSourceType
    ) {
      fields.field_repair_information_resourc = params.repairInformationSourceType;
    }
  }

  const validation = validateRepairMonitorFormFields(fields);
  return { fields, validation };
}

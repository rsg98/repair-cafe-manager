import { describe, it, expect } from 'vitest';
import {
  REPAIR_MONITOR_ADD_NEW_BRAND,
  REPAIR_MONITOR_ADD_NEW_PRODUCT,
  REPAIR_MONITOR_UNKNOWN_BRAND,
  assignSessionReferenceNumbers,
  buildAndValidateRepairMonitorFormPayload,
  classifyRepairItemForRepairMonitor,
  extractStructuredItemFields,
  mapToCanonicalRepairMonitorProductQuery,
  matchBrandAutocompleteOption,
  matchProductAutocompleteOption,
  resolveFallbackRepairMonitorCategory,
  validateRepairMonitorFormFields,
} from '../src/utils/repairMonitorValidation';
import {
  executeSessionRepairMonitorRun,
  parseLoginFormHtml,
  parseRepairNodeFormHtml,
} from '../src/utils/repairMonitorHttp';
import { parseSyncRepairMonitorArgs } from '../src/utils/syncRepairMonitorArgs';
import { shouldAutoSyncResolvedTakenHomeItem } from '../src/services/repairMonitorService';

async function readRepoFile(relativePath: string): Promise<string> {
  const fsModule: string = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (fileUrl: URL, encoding: string) => string;
  };
  return fs.readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8');
}

const SAMPLE_LOGIN_HTML = `
<form class="user-login-form" id="user-login-form" action="/en/user/login" method="post">
  <input type="text" name="name" value="" />
  <input type="password" name="pass" />
  <input type="hidden" name="form_build_id" value="form-login-build-123" />
  <input type="hidden" name="form_id" value="user_login_form" />
  <input type="submit" name="op" value="Log in" />
</form>
`;

const SAMPLE_REPAIR_FORM_HTML = `
<form class="node-repair-form node-form" action="/en/node/add/repair" method="post" id="node-repair-form">
  <input type="hidden" name="changed" value="1796376263" />
  <input type="date" id="edit-field-repair-date-0-value" name="field_repair_date[0][value]" value="2026-12-04" required="required" />
  <input type="hidden" name="form_build_id" value="form-m1sao-VrpQroTI3_I7V" />
  <input type="hidden" name="form_token" value="miIhP1ozyKUbv5-token" />
  <input type="hidden" name="form_id" value="node_repair_form" />
  <span class="field-prefix">0435_2026_1204_</span>
  <input type="number" id="edit-field-reference-number-0-value" name="field_reference_number[0][value]" value="1" />
  <input class="form-autocomplete" data-autocomplete-path="/en/kind_product_autocomplete/taxonomy_term/default%3Ataxonomy_term/tok1" type="text" id="edit-field-kind-product-0-target-id" name="field_kind_product[0][target_id]" />
  <input class="form-autocomplete" data-autocomplete-path="/en/brand_autocomplete/taxonomy_term/default%3Ataxonomy_term/tok2" type="text" id="edit-field-brand-0-target-id" name="field_brand[0][target_id]" />
  <input class="form-autocomplete" data-autocomplete-path="/en/repairer_autocomplete/taxonomy_term/default%3Ataxonomy_term/tok3?selection_repair_cafe=42820" type="text" id="edit-field-repairer-0-target-id" name="field_repairer[0][target_id]" />
</form>
`;

describe('RepairMonitor Client-Side Validation & Taxonomy Mapping', () => {
  it('keeps frontend and Cloud Functions pure modules byte-identical across tsconfig roots', async () => {
    const [feVal, beVal, feHttp, beHttp, feArgs, beArgs] = await Promise.all([
      readRepoFile('src/utils/repairMonitorValidation.ts'),
      readRepoFile('functions/src/repairMonitorValidation.ts'),
      readRepoFile('src/utils/repairMonitorHttp.ts'),
      readRepoFile('functions/src/repairMonitorHttp.ts'),
      readRepoFile('src/utils/syncRepairMonitorArgs.ts'),
      readRepoFile('functions/src/scripts/syncRepairMonitorArgs.ts'),
    ]);
    expect(feVal).toBe(beVal);
    expect(feHttp).toBe(beHttp);
    expect(feArgs).toBe(beArgs);
  });

  it('mirrors autocomplete_fill_field and enforces drupal.states rules for custom products and brands', () => {
    // 1. Existing matched product + unknown blank brand -> "Unknown/n.a."
    const matched = buildAndValidateRepairMonitorFormPayload({
      sessionDate: '2026-12-04',
      referenceNumber: 7,
      matchedProductTerm: 'Toaster',
      customProductName: 'Toaster',
      categoryId: '1678',
      matchedBrandTerm: null,
      customBrandName: '',
      customerFaultDescription: 'Lever will not latch down',
      repairerName: 'Alice Tester',
      defectFound: 'Dirty latch electromagnet',
      repairedValue: 'yes',
      solutionText: 'Cleaned electromagnet pole faces',
      repairabilityScore: 8,
      submissionMode: 'COMPLETE_REPAIR',
    });

    expect(matched.validation.valid).toBe(true);
    expect(matched.fields['field_kind_product[0][target_id]']).toBe('Toaster');
    expect(matched.fields['field_kind_product[0][autocomplete_fill_field]']).toBe('Toaster');
    expect(matched.fields['field_kind_product[0][kp_other]']).toBe('');
    expect(matched.fields['field_brand[0][target_id]']).toBe(REPAIR_MONITOR_UNKNOWN_BRAND);
    expect(matched.fields['field_brand[0][autocomplete_fill_field]']).toBe(
      REPAIR_MONITOR_UNKNOWN_BRAND
    );
    expect(matched.fields['field_brand[0][other]']).toBe('');
    expect(matched.fields.field_repair_failed).toBe('_none');
    expect(matched.fields.field_repairability).toBe('8');
    expect(matched.fields.op).toBe('Complete repair');

    // 2. Unmatched custom product + unmatched custom brand -> triggers "Add new product" & "Add new brand"
    const custom = buildAndValidateRepairMonitorFormPayload({
      sessionDate: '2026-12-04',
      referenceNumber: 8,
      matchedProductTerm: null,
      customProductName: 'Heated Propagator Tray',
      categoryId: '1678',
      matchedBrandTerm: null,
      customBrandName: 'Garland',
      repairedValue: 'no',
      unfixableReasonId: '19830',
      submissionMode: 'SAVE_DRAFT',
    });

    expect(custom.validation.valid).toBe(true);
    expect(custom.fields['field_kind_product[0][target_id]']).toBe(
      REPAIR_MONITOR_ADD_NEW_PRODUCT
    );
    expect(custom.fields['field_kind_product[0][autocomplete_fill_field]']).toBe(
      REPAIR_MONITOR_ADD_NEW_PRODUCT
    );
    expect(custom.fields['field_kind_product[0][kp_other]']).toBe('Heated Propagator Tray');
    expect(custom.fields['field_brand[0][target_id]']).toBe(REPAIR_MONITOR_ADD_NEW_BRAND);
    expect(custom.fields['field_brand[0][other]']).toBe('Garland');
    expect(custom.fields.field_repair_failed).toBe('19830');
    expect(custom.fields.op).toBe('Save draft');

    // 3. Reject missing kp_other when target_id is "Add new product" or _none category
    const broken = validateRepairMonitorFormFields({
      ...custom.fields,
      'field_kind_product[0][kp_other]': '',
      field_categorie: '_none',
      'field_product_buildyear[0][value]': '1850',
    });
    expect(broken.valid).toBe(false);
    expect(broken.errors.some((e) => e.includes('kp_other'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('Category'))).toBe(true);
    expect(broken.errors.some((e) => e.includes('1900'))).toBe(true);
  });

  it('truncates field_cause_of_fault cleanly to <= 255 chars and preserves full text in field_fault', () => {
    const longFault = 'Intermittent thermal cutout failure '.repeat(10).trim();
    expect(longFault.length).toBeGreaterThan(255);

    const built = buildAndValidateRepairMonitorFormPayload({
      sessionDate: '2026-12-04',
      referenceNumber: 12,
      matchedProductTerm: 'Kettle',
      customProductName: 'Kettle',
      categoryId: '1678',
      matchedBrandTerm: 'Bosch',
      customBrandName: 'Bosch',
      customerFaultDescription: longFault,
      defectFound: 'Corroded base connector',
      repairedValue: 'half',
      adviceText: 'Descaled and advised replacement base',
      submissionMode: 'COMPLETE_REPAIR',
    });

    expect(built.validation.valid).toBe(true);
    expect(built.fields['field_cause_of_fault[0][value]'].length).toBeLessThanOrEqual(255);
    expect(built.fields['field_fault[0][value]']).toContain(longFault);
    expect(built.fields['field_fault[0][value]']).toContain('Corroded base connector');
  });

  it('extracts structured item fields, splits legacy brandModel strings, and matches slash synonyms', () => {
    // Explicit structured registration fields
    const structured = extractStructuredItemFields({
      category: 'TEXTILES',
      brandModel: 'Levi 501 Trousers / Jeans',
      itemType: 'Trousers / Jeans',
      brand: 'Levi',
      model: '501',
      faultDescription: 'Broken zip',
      powerType: 'NOT_APPLICABLE',
    });
    expect(structured.canonicalProductQuery).toBe('Trousers / pants');
    expect(structured.rawBrand).toBe('Levi');
    expect(structured.rawModel).toBe('501');

    // Historical CSV format: "Bosch - Kettle"
    const historical = extractStructuredItemFields({
      category: 'ELECTRICAL',
      brandModel: 'Bosch - Kettle',
      faultDescription: 'Leaking',
      powerType: 'MAINS_240V',
    });
    expect(historical.rawBrand).toBe('Bosch');
    expect(historical.canonicalProductQuery).toBe('Electric kettle / Electric jug');

    // Legacy concatenated format: "Dualit 2-Slice Toaster"
    const legacy = extractStructuredItemFields({
      category: 'ELECTRICAL',
      brandModel: 'Dualit 2-Slice Toaster',
      faultDescription: 'No heat',
      powerType: 'MAINS_240V',
    });
    expect(legacy.rawBrand).toBe('Dualit');
    expect(legacy.rawModel).toBe('2-Slice');
    expect(legacy.canonicalProductQuery).toBe('Toaster');

    // Slash-synonym matching on RepairMonitor autocomplete options
    const matchedSlash = matchProductAutocompleteOption('Secateurs', [
      {
        value: 'Pruning shears / Garden shears / Secateurs',
        label: 'Pruning shears / Garden shears / Secateurs',
      },
      { value: 'Add new product', label: 'Add new product' },
    ]);
    expect(matchedSlash).toBe('Pruning shears / Garden shears / Secateurs');

    expect(mapToCanonicalRepairMonitorProductQuery('Jewellery')).toBe('Jewelry');
    expect(
      matchBrandAutocompleteOption('Unknown', [
        { value: 'Unknown/n.a.', label: 'Unknown/n.a.' },
        { value: 'Add new brand', label: 'Add new brand' },
      ])
    ).toBeNull();
    expect(
      resolveFallbackRepairMonitorCategory({
        category: 'TOY',
        powerType: 'BATTERY_LOW_VOLTAGE',
        itemType: 'RC Racing Car',
      })
    ).toBe('1692');
  });

  it('classifies PAT 1 quarantines, defers unresolved TAKEN_HOME items, and skips walk-aways', () => {
    // PAT 1 quarantine
    const patQuarantine = classifyRepairItemForRepairMonitor({
      id: 'r1',
      cardNumber: 3,
      status: 'UNFIXABLE',
      item: {
        category: 'ELECTRICAL',
        brandModel: 'Heater',
        faultDescription: 'Smells of burning',
        powerType: 'MAINS_240V',
      },
      patInitial: {
        testerName: 'Pat Volunteer',
        outcome: 'DANGER_DO_NOT_ENERGIZE',
        cautionNotes: 'Live chassis short (0.05 MOhm)',
      },
    });
    expect(patQuarantine.eligibility).toBe('ELIGIBLE');
    if (patQuarantine.eligibility === 'ELIGIBLE') {
      expect(patQuarantine.repairedValue).toBe('no');
      expect(patQuarantine.unfixableReasonId).toBe('23953');
      expect(patQuarantine.repairerName).toBe('Pat Volunteer');
    }

    // Unresolved TAKEN_HOME
    const takenHome = classifyRepairItemForRepairMonitor({
      id: 'r2',
      cardNumber: 4,
      status: 'TAKEN_HOME',
      item: {
        category: 'MECHANICAL',
        brandModel: 'Clock',
        faultDescription: 'Stopped',
        powerType: 'MECHANICAL',
      },
      repair: { fixerName: 'Bob', outcome: 'TAKEN_HOME' },
    });
    expect(takenHome.eligibility).toBe('DEFERRED_TAKEN_HOME');

    // Walk-away REGISTERED
    const walkAway = classifyRepairItemForRepairMonitor({
      id: 'r3',
      cardNumber: null,
      status: 'REGISTERED',
      item: {
        category: 'TEXTILES',
        brandModel: 'Coat',
        faultDescription: 'Tear',
        powerType: 'NOT_APPLICABLE',
      },
    });
    expect(walkAway.eligibility).toBe('SKIPPED_UNASSESSED');

    // Deterministic cardless fallback reference numbers
    const refs = assignSessionReferenceNumbers(
      [
        { id: 'item_b', cardNumber: null },
        { id: 'item_a', cardNumber: null },
        { id: 'item_carded', cardNumber: 14 },
      ],
      new Set([14, 901])
    );
    expect(refs.get('item_carded')).toBe(14);
    expect(refs.get('item_a')).toBe(902);
    expect(refs.get('item_b')).toBe(903);

    // Taken Home auto-sync helper
    expect(
      shouldAutoSyncResolvedTakenHomeItem({
        sessionStatus: 'FINALIZED',
        isTestSession: false,
        resolvedOutcome: 'FIXED',
        systemSettings: {
          activeSessionId: null,
          repairMonitorConfigured: true,
          repairMonitorMode: 'SAVE_DRAFT',
        },
      })
    ).toBe(true);
    expect(
      shouldAutoSyncResolvedTakenHomeItem({
        sessionStatus: 'FINALIZED',
        isTestSession: true,
        resolvedOutcome: 'FIXED',
        systemSettings: {
          activeSessionId: null,
          repairMonitorConfigured: true,
          repairMonitorMode: 'COMPLETE_REPAIR',
        },
      })
    ).toBe(false);
  });
});

describe('RepairMonitor Drupal 10 HTTP Transport & CLI Parser', () => {
  it('parses login and node/add/repair tokens and dynamic café discovery metadata', () => {
    expect(parseLoginFormHtml(SAMPLE_LOGIN_HTML)).toEqual({
      formBuildId: 'form-login-build-123',
    });

    const meta = parseRepairNodeFormHtml(SAMPLE_REPAIR_FORM_HTML);
    expect(meta.formBuildId).toBe('form-m1sao-VrpQroTI3_I7V');
    expect(meta.formToken).toBe('miIhP1ozyKUbv5-token');
    expect(meta.changed).toBe('1796376263');
    expect(meta.cafeNodeId).toBe(42820);
    expect(meta.cafeNumber).toBe('0435');
    expect(meta.kindProductAutocompletePath).toContain('kind_product_autocomplete');
  });

  it('executes DRY_RUN with zero POST /en/node/add/repair requests and deduplicates on COMPLETE_REPAIR', async () => {
    const postRepairBodies: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/en/user/login') && method === 'GET') {
        return new Response(SAMPLE_LOGIN_HTML, { status: 200 });
      }
      if (url.endsWith('/en/user/login') && method === 'POST') {
        return new Response('', {
          status: 303,
          headers: {
            'set-cookie': 'SSESSabc123=sessiontoken999; path=/; HttpOnly; Secure',
            location: '/en/user/7461',
          },
        });
      }
      if (url.endsWith('/en/node/add/repair') && method === 'GET') {
        return new Response(SAMPLE_REPAIR_FORM_HTML, { status: 200 });
      }
      if (url.includes('/en/jsonapi/node/repair')) {
        // Card #1 already exists remotely on RepairMonitor
        return new Response(
          JSON.stringify({
            data: [
              {
                attributes: {
                  field_reference_number: 1,
                  field_reference_id: '0435_2026_1204_001',
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/vnd.api+json' } }
        );
      }
      if (url.includes('kind_product_autocomplete')) {
        return new Response(
          JSON.stringify([
            { value: 'Toaster', label: 'Toaster' },
            { value: 'Add new product', label: 'Add new product' },
          ]),
          { status: 200 }
        );
      }
      if (url.includes('/en/jsonapi/taxonomy_term/kind_product')) {
        return new Response(
          JSON.stringify({
            data: [
              {
                relationships: {
                  field_category: {
                    data: { meta: { drupal_internal__target_id: 1678 } },
                  },
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes('brand_autocomplete')) {
        return new Response(
          JSON.stringify([
            { value: 'Dualit', label: 'Dualit' },
            { value: 'Unknown/n.a.', label: 'Unknown/n.a.' },
            { value: 'Add new brand', label: 'Add new brand' },
          ]),
          { status: 200 }
        );
      }
      if (url.endsWith('/en/node/add/repair') && method === 'POST') {
        postRepairBodies.push(String(init?.body || ''));
        return new Response('', {
          status: 303,
          headers: { location: '/en/repairs/closed' },
        });
      }
      return new Response('Not found', { status: 404 });
    };

    const sampleItems = [
      {
        id: 'already_remote',
        cardNumber: 1,
        status: 'COMPLETED',
        item: {
          category: 'ELECTRICAL',
          brandModel: 'Kettle',
          faultDescription: 'Switch broken',
          powerType: 'MAINS_240V',
        },
        repair: { fixerName: 'Alice', outcome: 'FIXED', repairNotes: 'Replaced switch' },
      },
      {
        id: 'new_toaster',
        cardNumber: 2,
        status: 'COMPLETED',
        item: {
          category: 'ELECTRICAL',
          brandModel: 'Dualit Classic Toaster',
          itemType: 'Toaster',
          brand: 'Dualit',
          model: 'Classic',
          faultDescription: 'Element open circuit',
          powerType: 'MAINS_240V',
        },
        repair: {
          fixerName: 'Bob',
          outcome: 'FIXED',
          diagnosis: 'Broken centre element',
          repairNotes: 'Installed new ProHeat element',
          repairabilityScore: 9,
        },
      },
    ];

    // 1. DRY_RUN must make ZERO POST calls to /en/node/add/repair
    const dryRunRes = await executeSessionRepairMonitorRun({
      sessionDate: '2026-12-04',
      isTestSession: false,
      items: sampleItems,
      mode: 'DRY_RUN',
      username: 'Sutton Repair Cafe',
      password: 'test-password',
      fetchImpl: mockFetch,
      politeDelayMs: 0,
    });
    expect(postRepairBodies.length).toBe(0);
    expect(dryRunRes.syncedCount).toBe(1); // Card #1 matched remote JSON:API
    expect(dryRunRes.dryRunValidCount).toBe(1); // Card #2 validated cleanly

    // 2. Test session must be unconditionally rejected on live COMPLETE_REPAIR
    await expect(
      executeSessionRepairMonitorRun({
        sessionDate: '2026-12-04',
        isTestSession: true,
        items: sampleItems,
        mode: 'COMPLETE_REPAIR',
        username: 'Sutton Repair Cafe',
        password: 'test-password',
        fetchImpl: mockFetch,
        politeDelayMs: 0,
      })
    ).rejects.toThrow(/Test \/ Training session/);

    // 3. Official COMPLETE_REPAIR skips Card #1 (already remote) and POSTs only Card #2
    const liveRes = await executeSessionRepairMonitorRun({
      sessionDate: '2026-12-04',
      isTestSession: false,
      items: sampleItems,
      mode: 'COMPLETE_REPAIR',
      username: 'Sutton Repair Cafe',
      password: 'test-password',
      fetchImpl: mockFetch,
      politeDelayMs: 0,
    });
    expect(postRepairBodies.length).toBe(1);
    expect(liveRes.syncedCount).toBe(2);
    expect(liveRes.failedCount).toBe(0);

    const postedParams = new URLSearchParams(postRepairBodies[0]);
    expect(postedParams.get('field_reference_number[0][value]')).toBe('2');
    expect(postedParams.get('field_kind_product[0][target_id]')).toBe('Toaster');
    expect(postedParams.get('field_brand[0][target_id]')).toBe('Dualit');
    expect(postedParams.get('field_categorie')).toBe('1678');
    expect(postedParams.get('field_repairability')).toBe('9');
    expect(postedParams.get('op')).toBe('Complete repair');
  });

  it('parses sync-repairmonitor CLI arguments and enforces dry-run by default', () => {
    const defaultSession = parseSyncRepairMonitorArgs(['--session', '20241012-yourspace']);
    expect(defaultSession.command).toBe('sync-session');
    expect(defaultSession.dryRun).toBe(true);
    expect(defaultSession.mode).toBe('DRY_RUN');

    const confirmedDraft = parseSyncRepairMonitorArgs([
      '--session',
      '20241012-yourspace',
      '--confirm',
    ]);
    expect(confirmedDraft.dryRun).toBe(false);
    expect(confirmedDraft.mode).toBe('SAVE_DRAFT');

    const confirmedComplete = parseSyncRepairMonitorArgs([
      '--all',
      '--confirm',
      '--mode',
      'COMPLETE_REPAIR',
      '--retry-failed',
    ]);
    expect(confirmedComplete.command).toBe('sync-all');
    expect(confirmedComplete.mode).toBe('COMPLETE_REPAIR');
    expect(confirmedComplete.retryFailedOnly).toBe(true);

    expect(() =>
      parseSyncRepairMonitorArgs(['--session', '20241012-yourspace', '--dry-run', '--confirm'])
    ).toThrow(/Cannot pass both/);
  });
});

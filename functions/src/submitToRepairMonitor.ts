/**
 * @file functions/src/submitToRepairMonitor.ts
 *
 * Cloud Functions v2 entrypoints and Firestore persistence layer for automated
 * RepairMonitor.org synchronisation:
 *   1. `configureRepairMonitorCredentials` (`onCall`): Organiser Web UI management
 *      of GCP Secret Manager credentials (`SAVE`, `TEST`, `CLEAR`, `SET_MODE`).
 *   2. `submitToRepairMonitor` (`onCall`): Callable API shim for dry-runs, manual
 *      session syncs, failed-item retries, and single-item `TAKEN_HOME` resolutions.
 *   3. `onSessionFinalizedRepairMonitor` (`onDocumentUpdated`): Non-blocking async
 *      background trigger firing when a non-test session transitions to `FINALIZED`.
 */

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore, FieldValue, Firestore } from "firebase-admin/firestore";
import { defaultRepairMonitorMode, RepairMonitorMode } from "./config";
import { verifyOrganizerCaller } from "./finalizeSession";
import {
  saveCredentialsToSecretManager,
  readCredentialsFromSecretManager,
  deleteCredentialsFromSecretManager,
  StoredRepairMonitorCredentials,
} from "./repairMonitorSecrets";
import {
  executeSessionRepairMonitorRun,
  verifyAndDiscoverCafe,
  RepairItemWithSyncLike,
  ItemSyncRunOutcome,
} from "./repairMonitorHttp";

function getDb(): Firestore {
  if (!getApps().length) {
    initializeApp();
  }
  return getFirestore();
}

const VALID_MODES: ReadonlySet<string> = new Set([
  "DISABLED",
  "DRY_RUN",
  "SAVE_DRAFT",
  "COMPLETE_REPAIR",
]);

function isValidMode(val: unknown): val is RepairMonitorMode {
  return typeof val === "string" && VALID_MODES.has(val);
}

export interface SessionRepairMonitorSummaryDoc {
  status:
    | "IDLE"
    | "RUNNING"
    | "COMPLETED"
    | "PARTIAL_FAILURE"
    | "DRY_RUN_COMPLETED"
    | "SKIPPED_DISABLED";
  mode: RepairMonitorMode;
  syncedCount: number;
  draftCount: number;
  failedCount: number;
  deferredTakenHomeCount: number;
  skippedCount: number;
  lastSyncedAt: number;
  lastError?: string;
}

/**
 * Resolves the active `RepairMonitorMode` from `settings/system.repairMonitorMode`
 * with fallback to `defaultRepairMonitorMode` in backend config.
 */
export async function resolveEffectiveRepairMonitorMode(): Promise<{
  mode: RepairMonitorMode;
  configured: boolean;
}> {
  try {
    const snap = await getDb().collection("settings").doc("system").get();
    const data = snap.data();
    const rawMode = data?.repairMonitorMode;
    const mode = isValidMode(rawMode) ? rawMode : defaultRepairMonitorMode;
    const configured = Boolean(data?.repairMonitorConfigured);
    return { mode, configured };
  } catch {
    return { mode: defaultRepairMonitorMode, configured: false };
  }
}

function stripUndefinedFields<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) {
      clean[k] = v;
    }
  }
  return clean;
}

/**
 * Computes the merged session-wide `SessionRepairMonitorSummaryDoc` across all repair
 * documents in the session (handling single-item `TAKEN_HOME` updates and partial retries).
 */
function buildMergedSessionSummary(
  allItems: ReadonlyArray<RepairItemWithSyncLike>,
  updatedByRepairId: ReadonlyMap<string, ItemSyncRunOutcome>,
  mode: "DRY_RUN" | "SAVE_DRAFT" | "COMPLETE_REPAIR",
  now: number
): SessionRepairMonitorSummaryDoc {
  let syncedCount = 0;
  let draftCount = 0;
  let failedCount = 0;
  let deferredTakenHomeCount = 0;
  let skippedCount = 0;
  let firstError: string | undefined;

  for (const item of allItems) {
    const fresh = updatedByRepairId.get(item.id);
    const status = fresh ? fresh.status : item.repairMonitorSync?.status;
    if (fresh?.error && !firstError) {
      firstError = fresh.error;
    }

    switch (status) {
      case "SYNCED_COMPLETE":
        syncedCount++;
        break;
      case "SYNCED_DRAFT":
        draftCount++;
        break;
      case "FAILED":
        failedCount++;
        break;
      case "DEFERRED_TAKEN_HOME":
        deferredTakenHomeCount++;
        break;
      case "SKIPPED_UNASSESSED":
        skippedCount++;
        break;
      default:
        break;
    }
  }

  let overallStatus: SessionRepairMonitorSummaryDoc["status"];
  if (mode === "DRY_RUN") {
    overallStatus = failedCount > 0 ? "PARTIAL_FAILURE" : "DRY_RUN_COMPLETED";
  } else if (failedCount > 0) {
    overallStatus = "PARTIAL_FAILURE";
  } else {
    overallStatus = "COMPLETED";
  }

  const summary: SessionRepairMonitorSummaryDoc = {
    status: overallStatus,
    mode,
    syncedCount,
    draftCount,
    failedCount,
    deferredTakenHomeCount,
    skippedCount,
    lastSyncedAt: now,
  };
  if (firstError) {
    summary.lastError = firstError;
  }
  return summary;
}

export interface RunFirestoreSessionSyncParams {
  sessionId: string;
  mode: "DRY_RUN" | "SAVE_DRAFT" | "COMPLETE_REPAIR";
  targetRepairId?: string;
  retryFailedOnly?: boolean;
  forceResync?: boolean;
  persistFirestoreUpdates?: boolean;
  credentialsOverride?: StoredRepairMonitorCredentials;
  dbOverride?: Firestore;
  projectIdOverride?: string;
}

/**
 * Core server-side orchestrator shared by the Callable API shim, the async Firestore
 * `onDocumentUpdated` trigger, and the Admin backfill CLI (`syncRepairMonitor.ts`).
 */
export async function runFirestoreSessionRepairMonitorSync(
  params: RunFirestoreSessionSyncParams
): Promise<{
  summary: SessionRepairMonitorSummaryDoc;
  outcomes: ItemSyncRunOutcome[];
  cafeNumber: string | null;
}> {
  const db = params.dbOverride ?? getDb();
  const persist = params.persistFirestoreUpdates !== false;
  const sessionRef = db.collection("sessions").doc(params.sessionId);
  const analyticsRef = db.collection("analytics").doc(params.sessionId);

  const [sessionSnap, analyticsSnap] = await Promise.all([
    sessionRef.get(),
    analyticsRef.get(),
  ]);

  if (!sessionSnap.exists) {
    throw new Error(`Session "${params.sessionId}" was not found in Firestore.`);
  }

  const sessionData = sessionSnap.data() ?? {};
  const isTestSession = Boolean(sessionData.isTest);
  if (isTestSession && params.mode !== "DRY_RUN") {
    throw new Error(
      `Session "${params.sessionId}" is marked as a Test Session and cannot be submitted to live RepairMonitor.org.`
    );
  }

  const sessionDate = typeof sessionData.date === "string" ? sessionData.date : "";
  if (!sessionDate) {
    throw new Error(`Session "${params.sessionId}" is missing a valid YYYY-MM-DD date.`);
  }

  // Load credentials from GCP Secret Manager (or explicit CLI override)
  const creds =
    params.credentialsOverride ??
    (await readCredentialsFromSecretManager({
      projectId: params.projectIdOverride,
    }));
  if (!creds) {
    throw new Error(
      "RepairMonitor credentials are not configured in Google Cloud Secret Manager. Configure them in Reports View or via environment variables."
    );
  }

  // Stamp RUNNING status when persisting a live session sync
  if (persist && params.mode !== "DRY_RUN" && !params.targetRepairId) {
    const runningSummary: Partial<SessionRepairMonitorSummaryDoc> = {
      status: "RUNNING",
      mode: params.mode,
      lastSyncedAt: Date.now(),
    };
    const startBatch = db.batch();
    startBatch.set(sessionRef, { repairMonitorSync: runningSummary }, { merge: true });
    if (analyticsSnap.exists) {
      startBatch.set(analyticsRef, { repairMonitorSync: runningSummary }, { merge: true });
    }
    await startBatch.commit();
  }

  // Load all repair items in the session
  const repairsSnap = await sessionRef.collection("repairs").get();
  const items: RepairItemWithSyncLike[] = repairsSnap.docs.map((docSnap) => {
    const d = docSnap.data();
    return {
      id: docSnap.id,
      cardNumber: typeof d.cardNumber === "number" ? d.cardNumber : null,
      status: typeof d.status === "string" ? d.status : "REGISTERED",
      item: {
        category: d.item?.category || "OTHER",
        brandModel: d.item?.brandModel || "",
        itemType: d.item?.itemType,
        brand: d.item?.brand,
        model: d.item?.model,
        faultDescription: d.item?.faultDescription || "",
        powerType: d.item?.powerType || "OTHER",
      },
      patInitial: d.patInitial,
      repair: d.repair,
      wasTakenHome: Boolean(d.wasTakenHome),
      takenHome: d.takenHome,
      repairMonitorSync: d.repairMonitorSync,
    };
  });

  // Execute RepairMonitor HTTP batch run
  const runResult = await executeSessionRepairMonitorRun({
    sessionDate,
    isTestSession,
    items,
    mode: params.mode,
    username: creds.username,
    password: creds.password,
    targetRepairId: params.targetRepairId,
    retryFailedOnly: params.retryFailedOnly,
    forceResync: params.forceResync,
  });

  const now = Date.now();
  const updatedByRepairId = new Map<string, ItemSyncRunOutcome>();
  for (const out of runResult.outcomes) {
    updatedByRepairId.set(out.repairId, out);
  }

  const summary = buildMergedSessionSummary(
    items,
    updatedByRepairId,
    params.mode,
    now
  );

  // Persist per-item sync records (chunked <= 200 items per batch) and session/analytics summaries
  if (persist) {
    const CHUNK_SIZE = 200;
    for (let i = 0; i < runResult.outcomes.length; i += CHUNK_SIZE) {
      const chunk = runResult.outcomes.slice(i, i + CHUNK_SIZE);
      const batch = db.batch();
      for (const out of chunk) {
        const itemRef = sessionRef.collection("repairs").doc(out.repairId);
        const itemSyncPayload = stripUndefinedFields({
          status: out.status,
          referenceNumber: out.referenceNumber,
          referenceId: out.referenceId,
          mode: params.mode,
          syncedAt: now,
          error: out.error ?? FieldValue.delete(),
        });
        batch.set(itemRef, { repairMonitorSync: itemSyncPayload }, { merge: true });
      }
      await batch.commit();
    }

    const cleanSummary = stripUndefinedFields({
      ...summary,
      lastError: summary.lastError ?? FieldValue.delete(),
    });
    const summaryBatch = db.batch();
    summaryBatch.set(
      sessionRef,
      { repairMonitorSync: cleanSummary },
      { merge: true }
    );
    if (analyticsSnap.exists) {
      summaryBatch.set(
        analyticsRef,
        { repairMonitorSync: cleanSummary },
        { merge: true }
      );
    }
    await summaryBatch.commit();
  }

  return {
    summary: stripUndefinedFields({ ...summary }) as unknown as SessionRepairMonitorSummaryDoc,
    outcomes: runResult.outcomes,
    cafeNumber: runResult.cafeNumber,
  };
}

/**
 * Callable Cloud Function: `configureRepairMonitorCredentials`
 * Allows authorised organisers in `/reports` to verify & save credentials to GCP Secret
 * Manager, test the stored connection, clear credentials, or change runtime submission mode.
 */
export const configureRepairMonitorCredentials = onCall(
  {
    timeoutSeconds: 60,
    memory: "256MiB",
  },
  async (request) => {
    await verifyOrganizerCaller(request);

    const action = request.data?.action;
    const callerEmail = request.auth?.token?.email ?? "organiser";
    const db = getDb();
    const settingsRef = db.collection("settings").doc("system");

    if (action === "SAVE") {
      const username =
        typeof request.data?.username === "string"
          ? request.data.username.trim()
          : "";
      const password =
        typeof request.data?.password === "string" ? request.data.password : "";
      const requestedMode = request.data?.mode;

      if (!username || !password) {
        throw new HttpsError(
          "invalid-argument",
          "Both RepairMonitor username and password must be provided."
        );
      }

      // 1. Verify credentials read-only against RepairMonitor before persisting
      let discoveredCafeNumber: string | null = null;
      try {
        const discovered = await verifyAndDiscoverCafe(username, password);
        discoveredCafeNumber = discovered.cafeNumber;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Login verification failed.";
        throw new HttpsError("failed-precondition", msg);
      }

      // 2. Store in Google Cloud Secret Manager (destroying prior versions)
      try {
        await saveCredentialsToSecretManager(username, password);
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Failed to write to Secret Manager.";
        throw new HttpsError("internal", msg);
      }

      // 3. Determine initial mode (defaulting to SAVE_DRAFT on first setup if currently DISABLED/unset)
      const currentSettings = (await settingsRef.get()).data() ?? {};
      let nextMode: RepairMonitorMode = "SAVE_DRAFT";
      if (isValidMode(requestedMode) && requestedMode !== "DISABLED") {
        nextMode = requestedMode;
      } else if (
        isValidMode(currentSettings.repairMonitorMode) &&
        currentSettings.repairMonitorMode !== "DISABLED"
      ) {
        nextMode = currentSettings.repairMonitorMode;
      }

      const now = Date.now();
      await settingsRef.set(
        stripUndefinedFields({
          repairMonitorConfigured: true,
          repairMonitorUsername: username,
          repairMonitorCafeNumber: discoveredCafeNumber ?? FieldValue.delete(),
          repairMonitorMode: nextMode,
          repairMonitorCredentialsUpdatedAt: now,
          repairMonitorCredentialsUpdatedBy: callerEmail,
          updatedAt: now,
        }),
        { merge: true }
      );

      return {
        success: true,
        configured: true,
        username,
        cafeNumber: discoveredCafeNumber,
        mode: nextMode,
      };
    }

    if (action === "TEST") {
      const creds = await readCredentialsFromSecretManager();
      if (!creds) {
        throw new HttpsError(
          "failed-precondition",
          "No RepairMonitor credentials are currently stored in Secret Manager."
        );
      }
      try {
        const discovered = await verifyAndDiscoverCafe(
          creds.username,
          creds.password
        );
        return {
          success: true,
          username: creds.username,
          cafeNumber: discovered.cafeNumber,
          cafeNodeId: discovered.cafeNodeId,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Connection test failed.";
        throw new HttpsError("failed-precondition", msg);
      }
    }

    if (action === "CLEAR") {
      try {
        await deleteCredentialsFromSecretManager();
      } catch (err: unknown) {
        const msg =
          err instanceof Error ? err.message : "Failed to clear Secret Manager secret.";
        throw new HttpsError("internal", msg);
      }

      const now = Date.now();
      await settingsRef.set(
        {
          repairMonitorConfigured: false,
          repairMonitorUsername: FieldValue.delete(),
          repairMonitorCafeNumber: FieldValue.delete(),
          repairMonitorMode: "DISABLED",
          repairMonitorCredentialsUpdatedAt: now,
          repairMonitorCredentialsUpdatedBy: callerEmail,
          updatedAt: now,
        },
        { merge: true }
      );

      return {
        success: true,
        configured: false,
        mode: "DISABLED" as RepairMonitorMode,
      };
    }

    if (action === "SET_MODE") {
      const nextMode = request.data?.mode;
      if (!isValidMode(nextMode)) {
        throw new HttpsError(
          "invalid-argument",
          "Valid RepairMonitor mode (DISABLED, DRY_RUN, SAVE_DRAFT, or COMPLETE_REPAIR) is required."
        );
      }
      await settingsRef.set(
        {
          repairMonitorMode: nextMode,
          updatedAt: Date.now(),
        },
        { merge: true }
      );
      return { success: true, mode: nextMode };
    }

    throw new HttpsError(
      "invalid-argument",
      'Unsupported action. Expected "SAVE", "TEST", "CLEAR", or "SET_MODE".'
    );
  }
);

/**
 * Callable Cloud Function API Shim: `submitToRepairMonitor`
 * Invoked by organisers for pre-flight dry-runs, manual session syncs, failed-item
 * retries, and single-item post-session `TAKEN_HOME` resolutions.
 */
export const submitToRepairMonitor = onCall(
  {
    timeoutSeconds: 540,
    memory: "256MiB",
    maxInstances: 1,
  },
  async (request) => {
    await verifyOrganizerCaller(request);

    const sessionId =
      typeof request.data?.sessionId === "string"
        ? request.data.sessionId.trim()
        : "";
    if (!sessionId) {
      throw new HttpsError("invalid-argument", "A valid sessionId is required.");
    }

    const targetRepairId =
      typeof request.data?.repairId === "string" && request.data.repairId.trim()
        ? request.data.repairId.trim()
        : undefined;
    const retryFailedOnly = Boolean(request.data?.retryFailedOnly);
    const forceResync = Boolean(request.data?.forceResync);

    const { mode: configuredMode } = await resolveEffectiveRepairMonitorMode();
    const rawOverride = request.data?.modeOverride;
    const effectiveMode = isValidMode(rawOverride) ? rawOverride : configuredMode;

    if (effectiveMode === "DISABLED") {
      throw new HttpsError(
        "failed-precondition",
        "RepairMonitor synchronisation is currently set to Disabled. Select Dry-Run, Save Draft, or Complete Repair first."
      );
    }

    try {
      const result = await runFirestoreSessionRepairMonitorSync({
        sessionId,
        mode: effectiveMode,
        targetRepairId,
        retryFailedOnly,
        forceResync,
      });

      return {
        success: result.summary.failedCount === 0,
        sessionId,
        cafeNumber: result.cafeNumber,
        summary: result.summary,
      };
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "RepairMonitor submission failed.";
      throw new HttpsError("failed-precondition", message);
    }
  }
);

/**
 * Firestore v2 Background Document Trigger: `onSessionFinalizedRepairMonitor`
 * Automatically fires asynchronously whenever a non-test session transitions from
 * active to `FINALIZED` (whether finalised via Cloud Function or offline client sync).
 */
export const onSessionFinalizedRepairMonitor = onDocumentUpdated(
  {
    document: "sessions/{sessionId}",
    timeoutSeconds: 540,
    memory: "256MiB",
    maxInstances: 1,
  },
  async (event) => {
    const sessionId = event.params.sessionId;
    const beforeData = event.data?.before.data();
    const afterData = event.data?.after.data();

    if (!afterData) {
      return;
    }

    // Trigger strictly on transition into FINALIZED status
    const transitionedToFinalized =
      beforeData?.status !== "FINALIZED" && afterData.status === "FINALIZED";
    if (!transitionedToFinalized) {
      return;
    }

    // Hard guardrail: never auto-submit Test / Training sessions
    if (afterData.isTest) {
      console.info(
        `[RepairMonitor] Skipping test session "${sessionId}" on finalization.`
      );
      return;
    }

    const { mode } = await resolveEffectiveRepairMonitorMode();
    if (mode === "DISABLED") {
      console.info(
        `[RepairMonitor] Skipping session "${sessionId}" because repairMonitorMode is DISABLED.`
      );
      return;
    }

    try {
      const result = await runFirestoreSessionRepairMonitorSync({
        sessionId,
        mode,
      });
      console.info(
        `[RepairMonitor] Completed background sync for session "${sessionId}" (mode=${mode}): synced=${result.summary.syncedCount}, drafts=${result.summary.draftCount}, failed=${result.summary.failedCount}, deferred=${result.summary.deferredTakenHomeCount}.`
      );
    } catch (err: unknown) {
      console.error(
        `[RepairMonitor] Background sync error for session "${sessionId}":`,
        err
      );
      const message =
        err instanceof Error ? err.message : "Background RepairMonitor sync failed.";
      const fallbackSummary: SessionRepairMonitorSummaryDoc = {
        status: "PARTIAL_FAILURE",
        mode,
        syncedCount: 0,
        draftCount: 0,
        failedCount: 1,
        deferredTakenHomeCount: 0,
        skippedCount: 0,
        lastSyncedAt: Date.now(),
        lastError: message,
      };
      const db = getDb();
      const batch = db.batch();
      batch.set(
        db.collection("sessions").doc(sessionId),
        { repairMonitorSync: fallbackSummary },
        { merge: true }
      );
      batch.set(
        db.collection("analytics").doc(sessionId),
        { repairMonitorSync: fallbackSummary },
        { merge: true }
      );
      await batch.commit().catch(() => {
        // Ignore secondary error writing fallback status
      });
    }
  }
);

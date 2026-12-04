/**
 * @file functions/src/scripts/syncRepairMonitor.ts
 *
 * Administrator CLI script for auditing finalised Repair Café sessions (`--list`),
 * running read-only pre-flight validation against RepairMonitor.org (`--dry-run`),
 * and backfilling historical sessions (`--session <id>` or `--all` with `--confirm`).
 */

import { Firestore } from "firebase-admin/firestore";
import { initAdminFirestore, formatAdminCliError } from "./adminFirestore";
import {
  parseSyncRepairMonitorArgs,
  SyncRepairMonitorCliOptions,
} from "./syncRepairMonitorArgs";
import { runFirestoreSessionRepairMonitorSync } from "../submitToRepairMonitor";
import { readCredentialsFromSecretManager } from "../repairMonitorSecrets";

function printUsage(): void {
  console.log(`
RepairMonitor Synchronisation & Historical Backfill CLI
Usage:
  npm run sync-repairmonitor -- --list [--project <projectId>]
  npm run sync-repairmonitor -- --session <sessionId> [--dry-run] [--project <projectId>]
  npm run sync-repairmonitor -- --session <sessionId> --confirm [--mode SAVE_DRAFT|COMPLETE_REPAIR] [--retry-failed] [--force]
  npm run sync-repairmonitor -- --all [--dry-run]
  npm run sync-repairmonitor -- --all --confirm [--mode SAVE_DRAFT|COMPLETE_REPAIR] [--retry-failed]

Notes:
  - Defaults safely to read-only --dry-run (zero POST submissions to repairmonitor.org) unless --confirm is supplied.
  - When --confirm is supplied without --mode, defaults to SAVE_DRAFT (Outstanding Repairs queue).
  - Reads credentials from GCP Secret Manager (repairmonitor-credentials) or REPAIRMONITOR_USERNAME / REPAIRMONITOR_PASSWORD env vars.
`);
}

interface OfficialSessionRow {
  sessionId: string;
  date: string;
  name: string;
  status: string;
  isTest: boolean;
  syncStatus: string;
  syncedCount: number;
  draftCount: number;
  failedCount: number;
  deferredCount: number;
}

async function listSessionsForRepairMonitor(
  db: Firestore
): Promise<OfficialSessionRow[]> {
  const snap = await db.collection("sessions").get();
  const rows: OfficialSessionRow[] = snap.docs.map((docSnap) => {
    const d = docSnap.data();
    const sync = d.repairMonitorSync ?? {};
    return {
      sessionId: docSnap.id,
      date: typeof d.date === "string" ? d.date : "",
      name: typeof d.name === "string" ? d.name : docSnap.id,
      status: typeof d.status === "string" ? d.status : "UNKNOWN",
      isTest: Boolean(d.isTest),
      syncStatus: typeof sync.status === "string" ? sync.status : "NOT_SYNCED",
      syncedCount: typeof sync.syncedCount === "number" ? sync.syncedCount : 0,
      draftCount: typeof sync.draftCount === "number" ? sync.draftCount : 0,
      failedCount: typeof sync.failedCount === "number" ? sync.failedCount : 0,
      deferredCount:
        typeof sync.deferredTakenHomeCount === "number"
          ? sync.deferredTakenHomeCount
          : 0,
    };
  });

  return rows.sort((a, b) => b.date.localeCompare(a.date));
}

function renderListTable(rows: OfficialSessionRow[]): void {
  if (rows.length === 0) {
    console.log("No sessions found in Firestore.");
    return;
  }

  console.log(
    "\nDate        | Session ID                 | State     | Test | RM Status         | Complete | Draft | Failed | Deferred"
  );
  console.log("-".repeat(118));
  for (const r of rows) {
    console.log(
      `${r.date.padEnd(11)} | ${r.sessionId.slice(0, 26).padEnd(26)} | ${r.status.padEnd(
        9
      )} | ${(r.isTest ? "YES" : "no").padEnd(4)} | ${r.syncStatus.padEnd(
        17
      )} | ${String(r.syncedCount).padStart(8)} | ${String(
        r.draftCount
      ).padStart(5)} | ${String(r.failedCount).padStart(6)} | ${String(
        r.deferredCount
      ).padStart(8)}`
    );
  }
  console.log("");
}

async function runCli(options: SyncRepairMonitorCliOptions): Promise<void> {
  if (options.command === "help") {
    printUsage();
    return;
  }

  const { db, projectId, source } = initAdminFirestore(options.projectId);
  console.log(`Connected to Firebase project: ${projectId} (via ${source})`);

  if (options.command === "list") {
    const rows = await listSessionsForRepairMonitor(db);
    renderListTable(rows);
    return;
  }

  const creds = await readCredentialsFromSecretManager({ projectId });
  if (!creds) {
    throw new Error(
      "No RepairMonitor credentials found in Secret Manager (repairmonitor-credentials) or REPAIRMONITOR_USERNAME / REPAIRMONITOR_PASSWORD environment variables."
    );
  }

  let targetSessionIds: string[] = [];
  if (options.command === "sync-session" && options.sessionId) {
    targetSessionIds = [options.sessionId];
  } else if (options.command === "sync-all") {
    const rows = await listSessionsForRepairMonitor(db);
    targetSessionIds = rows
      .filter((r) => r.status === "FINALIZED" && !r.isTest)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((r) => r.sessionId);
  }

  if (targetSessionIds.length === 0) {
    console.log("No eligible FINALIZED non-test sessions found to process.");
    return;
  }

  console.log(
    `\nExecuting mode=${options.mode} (${
      options.dryRun
        ? "READ-ONLY DRY-RUN — zero POSTs to RepairMonitor"
        : "LIVE SUBMISSION CONFIRMED"
    }) across ${targetSessionIds.length} session(s)...\n`
  );

  for (const sessionId of targetSessionIds) {
    console.log(`--- Session: ${sessionId} ---`);
    const result = await runFirestoreSessionRepairMonitorSync({
      sessionId,
      mode: options.mode,
      retryFailedOnly: options.retryFailedOnly,
      forceResync: options.forceResync,
      persistFirestoreUpdates: !options.dryRun,
      credentialsOverride: creds,
      dbOverride: db,
      projectIdOverride: projectId,
    });

    const dryRunValid = result.outcomes.filter(
      (o) => o.status === "DRY_RUN_VALID"
    ).length;

    console.log(
      `  Café #${result.cafeNumber ?? "unknown"} | Complete: ${
        result.summary.syncedCount
      } | Drafts: ${result.summary.draftCount} | Dry-Run Valid: ${dryRunValid} | Failed: ${
        result.summary.failedCount
      } | Deferred Taken-Home: ${
        result.summary.deferredTakenHomeCount
      } | Skipped Unassessed: ${result.summary.skippedCount}`
    );

    for (const out of result.outcomes) {
      if (out.status === "FAILED") {
        console.warn(
          `    [FAILED] ${out.repairId} (Ref #${out.referenceNumber ?? "?"}): ${
            out.error
          }`
        );
      } else if (options.dryRun && out.previewFields) {
        const f = out.previewFields;
        const prod =
          f["field_kind_product[0][kp_other]"] ||
          f["field_kind_product[0][target_id]"];
        const brand =
          f["field_brand[0][other]"] || f["field_brand[0][target_id]"];
        console.log(
          `    [DRY-RUN OK] Ref #${out.referenceNumber} | ${prod} (${brand}) | Cat ${f.field_categorie} | Repaired=${f.field_product_repaired}`
        );
      }
    }
  }
}

async function main(): Promise<void> {
  try {
    const parsed = parseSyncRepairMonitorArgs(process.argv.slice(2));
    await runCli(parsed);
  } catch (err: unknown) {
    console.error(`\nError: ${formatAdminCliError(err)}\n`);
    process.exitCode = 1;
  }
}

void main();

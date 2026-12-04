/**
 * @file src/services/repairMonitorService.ts
 *
 * Frontend service wrapper for the `configureRepairMonitorCredentials` and
 * `submitToRepairMonitor` Callable Cloud Functions.
 */

import { httpsCallable } from 'firebase/functions';
import { functions } from './firebase';
import {
  RepairMonitorMode,
  SessionRepairMonitorSummary,
  SystemSettings,
} from '../types';

export interface SaveRepairMonitorCredentialsResponse {
  success: boolean;
  configured: boolean;
  username: string;
  cafeNumber: string | null;
  mode: RepairMonitorMode;
}

export interface TestRepairMonitorCredentialsResponse {
  success: boolean;
  username: string;
  cafeNumber: string | null;
  cafeNodeId: number | null;
}

export interface ClearRepairMonitorCredentialsResponse {
  success: boolean;
  configured: boolean;
  mode: RepairMonitorMode;
}

export interface SetRepairMonitorModeResponse {
  success: boolean;
  mode: RepairMonitorMode;
}

export interface SubmitToRepairMonitorResponse {
  success: boolean;
  sessionId: string;
  cafeNumber: string | null;
  summary: SessionRepairMonitorSummary;
}

/**
 * Verifies RepairMonitor login credentials (read-only) and saves them to Google Cloud
 * Secret Manager via `configureRepairMonitorCredentials`.
 */
export async function saveAndVerifyRepairMonitorCredentials(params: {
  username: string;
  password: string;
  mode?: RepairMonitorMode;
}): Promise<SaveRepairMonitorCredentialsResponse> {
  const callable = httpsCallable<
    {
      action: 'SAVE';
      username: string;
      password: string;
      mode?: RepairMonitorMode;
    },
    SaveRepairMonitorCredentialsResponse
  >(functions, 'configureRepairMonitorCredentials');

  const res = await callable({
    action: 'SAVE',
    username: params.username.trim(),
    password: params.password,
    mode: params.mode,
  });
  return res.data;
}

/**
 * Performs a read-only login and form-access test using the credentials currently
 * stored in Google Cloud Secret Manager.
 */
export async function testStoredRepairMonitorConnection(): Promise<TestRepairMonitorCredentialsResponse> {
  const callable = httpsCallable<
    { action: 'TEST' },
    TestRepairMonitorCredentialsResponse
  >(functions, 'configureRepairMonitorCredentials');

  const res = await callable({ action: 'TEST' });
  return res.data;
}

/**
 * Destroys stored RepairMonitor secret versions in Google Cloud Secret Manager and
 * resets `settings/system` to `DISABLED`.
 */
export async function clearRepairMonitorCredentials(): Promise<ClearRepairMonitorCredentialsResponse> {
  const callable = httpsCallable<
    { action: 'CLEAR' },
    ClearRepairMonitorCredentialsResponse
  >(functions, 'configureRepairMonitorCredentials');

  const res = await callable({ action: 'CLEAR' });
  return res.data;
}

/**
 * Updates `settings/system.repairMonitorMode` at runtime without redeploying Cloud Functions.
 */
export async function updateRepairMonitorMode(
  mode: RepairMonitorMode
): Promise<SetRepairMonitorModeResponse> {
  const callable = httpsCallable<
    { action: 'SET_MODE'; mode: RepairMonitorMode },
    SetRepairMonitorModeResponse
  >(functions, 'configureRepairMonitorCredentials');

  const res = await callable({ action: 'SET_MODE', mode });
  return res.data;
}

/**
 * Triggers a session-wide or single-item submission / dry-run via the `submitToRepairMonitor`
 * Callable Cloud Function API shim.
 */
export async function triggerRepairMonitorSync(params: {
  sessionId: string;
  repairId?: string;
  modeOverride?: Exclude<RepairMonitorMode, 'DISABLED'>;
  retryFailedOnly?: boolean;
  forceResync?: boolean;
}): Promise<SubmitToRepairMonitorResponse> {
  const callable = httpsCallable<
    typeof params,
    SubmitToRepairMonitorResponse
  >(functions, 'submitToRepairMonitor');

  const res = await callable(params);
  return res.data;
}

/**
 * Pure helper determining whether an automatic background single-item sync should fire
 * after an organiser resolves a `TAKEN_HOME` item on a finalised official session.
 */
export function shouldAutoSyncResolvedTakenHomeItem(params: {
  sessionStatus: 'ACTIVE' | 'FINALIZED';
  isTestSession: boolean;
  resolvedOutcome: string;
  systemSettings?: SystemSettings | null;
}): boolean {
  if (params.sessionStatus !== 'FINALIZED' || params.isTestSession) {
    return false;
  }
  if (params.resolvedOutcome === 'TAKEN_HOME') {
    return false;
  }
  if (!params.systemSettings?.repairMonitorConfigured) {
    return false;
  }
  const mode = params.systemSettings.repairMonitorMode ?? 'DISABLED';
  return mode !== 'DISABLED';
}

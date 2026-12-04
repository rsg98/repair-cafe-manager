/**
 * @file src/components/reports/RepairMonitorSettingsModal.tsx
 *
 * Accessible WCAG 2.2 Level AA modal dialog allowing authorised Repair Café
 * organisers to configure, verify, test, or clear RepairMonitor.org credentials
 * stored in Google Cloud Secret Manager (`repairmonitor-credentials`).
 */

import React, { useState, useEffect } from 'react';
import {
  KeyRound,
  CheckCircle2,
  AlertTriangle,
  RefreshCw,
  Trash2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { RepairMonitorMode } from '../../types';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap';
import { ModalBackdrop } from '../common/ModalBackdrop';
import {
  saveAndVerifyRepairMonitorCredentials,
  testStoredRepairMonitorConnection,
  clearRepairMonitorCredentials,
} from '../../services/repairMonitorService';

export interface RepairMonitorSettingsModalProps {
  isOpen: boolean;
  configured: boolean;
  currentUsername?: string;
  currentCafeNumber?: string;
  currentMode: RepairMonitorMode;
  onClose: () => void;
  onUpdated: (nextState: {
    configured: boolean;
    username?: string;
    cafeNumber?: string;
    mode: RepairMonitorMode;
  }) => void;
}

export const RepairMonitorSettingsModal: React.FC<RepairMonitorSettingsModalProps> = ({
  isOpen,
  configured,
  currentUsername,
  currentCafeNumber,
  currentMode,
  onClose,
  onUpdated,
}) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [selectedMode, setSelectedMode] = useState<RepairMonitorMode>('SAVE_DRAFT');

  const [busyAction, setBusyAction] = useState<'SAVE' | 'TEST' | 'CLEAR' | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const dialogRef = useDialogFocusTrap({
    isOpen,
    onClose: () => {
      if (!busyAction) {
        onClose();
      }
    },
  });

  useEffect(() => {
    if (!isOpen) return;
    setUsername(currentUsername || '');
    setPassword('');
    setSelectedMode(
      currentMode === 'DISABLED' ? 'SAVE_DRAFT' : currentMode
    );
    setBusyAction(null);
    setConfirmingClear(false);
    setStatusMessage(null);
    setErrorMessage(null);
  }, [isOpen, currentUsername, currentMode]);

  if (!isOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setErrorMessage('Please enter both your RepairMonitor username and password.');
      return;
    }

    setBusyAction('SAVE');
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await saveAndVerifyRepairMonitorCredentials({
        username: username.trim(),
        password,
        mode: selectedMode,
      });
      setPassword('');
      const cafeLabel = res.cafeNumber ? ` (Café #${res.cafeNumber})` : '';
      setStatusMessage(
        `Verified login for "${res.username}"${cafeLabel} and saved credentials to Google Cloud Secret Manager.`
      );
      onUpdated({
        configured: true,
        username: res.username,
        cafeNumber: res.cafeNumber ?? undefined,
        mode: res.mode,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to verify and save RepairMonitor credentials.';
      setErrorMessage(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleTestConnection = async () => {
    setBusyAction('TEST');
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      const res = await testStoredRepairMonitorConnection();
      const cafeLabel = res.cafeNumber ? ` (Café #${res.cafeNumber})` : '';
      setStatusMessage(
        `Connection test passed: signed in as "${res.username}"${cafeLabel} with access to /en/node/add/repair.`
      );
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Stored RepairMonitor connection test failed.';
      setErrorMessage(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const handleClearSecret = async () => {
    setBusyAction('CLEAR');
    setErrorMessage(null);
    setStatusMessage(null);

    try {
      await clearRepairMonitorCredentials();
      setPassword('');
      setConfirmingClear(false);
      setStatusMessage(
        'Credentials removed from Google Cloud Secret Manager and automated submissions disabled.'
      );
      onUpdated({
        configured: false,
        username: undefined,
        cafeNumber: undefined,
        mode: 'DISABLED',
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to remove credentials from Secret Manager.';
      setErrorMessage(msg);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <ModalBackdrop>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="repairmonitor-settings-modal-title"
        tabIndex={-1}
        className="my-auto w-full max-w-lg rounded-3xl bg-white p-6 shadow-2xl border border-slate-200 outline-none"
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 pb-4 border-b border-slate-200">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center flex-shrink-0">
              <KeyRound className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h3
                id="repairmonitor-settings-modal-title"
                className="text-lg font-black text-slate-900"
              >
                RepairMonitor.org Credentials
              </h3>
              <p className="text-xs text-slate-600">
                Stored write-only in Google Cloud Secret Manager (never saved in Firestore)
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={onClose}
            aria-label="Close RepairMonitor credentials dialog"
            className="p-1.5 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 disabled:opacity-50 transition-colors"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Current Connection Status Banner */}
        <div className="mt-4 p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <ShieldCheck
              className={`h-4 w-4 flex-shrink-0 ${
                configured ? 'text-emerald-700' : 'text-slate-600'
              }`}
              aria-hidden="true"
            />
            {configured ? (
              <span className="text-slate-800 font-semibold">
                Connected as <strong>{currentUsername || 'Configured Account'}</strong>
                {currentCafeNumber ? ` • Café #${currentCafeNumber}` : ''}
              </span>
            ) : (
              <span className="text-slate-700 font-semibold">
                No credentials stored in Secret Manager yet
              </span>
            )}
          </div>

          {configured && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleTestConnection}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-slate-800 font-bold hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${busyAction === 'TEST' ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              {busyAction === 'TEST' ? 'Testing...' : 'Test Stored Login'}
            </button>
          )}
        </div>

        {/* Error Alert */}
        {errorMessage && (
          <div
            role="alert"
            className="mt-4 p-3.5 rounded-2xl bg-rose-50 border border-rose-300 text-rose-950 text-xs font-semibold flex items-start gap-2"
          >
            <AlertTriangle className="h-4 w-4 text-rose-700 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Success Status */}
        {statusMessage && (
          <div
            role="status"
            className="mt-4 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-950 text-xs font-semibold flex items-start gap-2"
          >
            <CheckCircle2 className="h-4 w-4 text-emerald-700 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}

        {/* Write-Only Credentials Form */}
        <form onSubmit={handleSave} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="repairmonitor-username"
              className="block text-xs font-bold text-slate-800 mb-1"
            >
              RepairMonitor Username <span className="text-rose-600">*</span>
            </label>
            <input
              id="repairmonitor-username"
              type="text"
              required
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="e.g. Sutton Repair Cafe"
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div>
            <label
              htmlFor="repairmonitor-password"
              className="block text-xs font-bold text-slate-800 mb-1"
            >
              {configured
                ? 'New / Updated Password'
                : 'RepairMonitor Password'}{' '}
              <span className="text-rose-600">*</span>
            </label>
            <input
              id="repairmonitor-password"
              type="password"
              required
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={
                configured
                  ? 'Enter password to update stored secret...'
                  : 'Enter your repairmonitor.org password...'
              }
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <div>
            <label
              htmlFor="repairmonitor-initial-mode"
              className="block text-xs font-bold text-slate-800 mb-1"
            >
              Submission Mode After Saving
            </label>
            <select
              id="repairmonitor-initial-mode"
              value={selectedMode}
              onChange={(e) => setSelectedMode(e.target.value as RepairMonitorMode)}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-sm text-slate-900 font-medium focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              <option value="SAVE_DRAFT">
                Save Draft (Recommended first — lands in Outstanding Repairs queue)
              </option>
              <option value="DRY_RUN">
                Dry-Run Only (Validate against live taxonomy, zero submissions)
              </option>
              <option value="COMPLETE_REPAIR">
                Complete Repair (Publish completed repairs immediately)
              </option>
            </select>
          </div>

          <div className="pt-2 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={busyAction !== null}
              className="px-4 py-2.5 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50 shadow-sm"
            >
              {busyAction === 'SAVE'
                ? 'Verifying & Saving...'
                : 'Verify & Save to Secret Manager'}
            </button>
          </div>
        </form>

        {/* Destructive Disconnect / Clear Secret Section */}
        {configured && (
          <div className="mt-5 pt-4 border-t border-slate-200">
            {!confirmingClear ? (
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setConfirmingClear(true)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-800 hover:text-rose-950"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                Disconnect &amp; Delete Stored Secret
              </button>
            ) : (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-rose-950">
                  Destroy secret in GCP Secret Manager and disable sync?
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => setConfirmingClear(false)}
                    className="px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-xs font-bold text-slate-700"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={handleClearSecret}
                    className="px-2.5 py-1 rounded-lg bg-rose-700 text-white text-xs font-bold hover:bg-rose-800"
                  >
                    {busyAction === 'CLEAR' ? 'Removing...' : 'Confirm Delete'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </ModalBackdrop>
  );
};

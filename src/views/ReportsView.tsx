/**
 * @file src/views/ReportsView.tsx
 *
 * Station 5: Community Impact & Repair Reports View.
 * Displays cumulative environmental and repair metrics across official finalized
 * sessions, category breakdown charts, grant-ready CSV exports, RepairMonitor.org
 * Secret Manager credentials & runtime mode controls, and an organiser Monthly
 * Session Archive with retroactive Test/Official classification and sync actions.
 */

import React, { useState, useEffect } from 'react';
import {
  BarChart3,
  Download,
  Leaf,
  Clock,
  Users,
  CheckCircle2,
  Zap,
  Calendar,
  Layers,
  PieChart,
  FlaskConical,
  Globe,
  KeyRound,
  RefreshCw,
  AlertTriangle,
  X,
} from 'lucide-react';
import {
  SessionAnalytics,
  SystemSettings,
  RepairMonitorMode,
  SessionRepairMonitorSummary,
} from '../types';
import {
  listAllAnalytics,
  filterAnalyticsForReporting,
  computeOfficialImpactTotals,
  resolveSessionVolunteerHours,
  exportAnalyticsToCsv,
  triggerCsvDownload,
} from '../services/analyticsService';
import { setSessionTestStatus } from '../services/sessionService';
import {
  updateRepairMonitorMode,
  triggerRepairMonitorSync,
} from '../services/repairMonitorService';
import { RepairMonitorSettingsModal } from '../components/reports/RepairMonitorSettingsModal';
import { useAuth } from '../hooks/useAuth';
import { cafeConfig } from '../config/cafe.config';

export interface ReportsViewProps {
  /** Optional global system settings document (`settings/system`). */
  systemSettings?: SystemSettings | null;
}

/** Props for a single metric card in the cumulative impact summary grid. */
interface KpiMetricCardProps {
  label: string;
  labelColorClass: string;
  iconBgClass: string;
  icon: React.ReactNode;
  primaryValue: string | number;
  unitLabel: string;
  caption: string;
}

/**
 * Renders a single KPI metric card in the top 5-card summary grid.
 */
const KpiMetricCard: React.FC<KpiMetricCardProps> = ({
  label,
  labelColorClass,
  iconBgClass,
  icon,
  primaryValue,
  unitLabel,
  caption,
}) => (
  // Card container with rounded border and subtle shadow
  <div className="bg-white p-5 sm:p-6 rounded-3xl border border-slate-200 shadow-sm relative overflow-hidden">
    <div className="flex items-center justify-between gap-2">
      <span className={`text-xs font-bold uppercase tracking-wider ${labelColorClass}`}>
        {label}
      </span>
      {/* Icon badge */}
      <div className={`p-2 rounded-xl flex-shrink-0 ${iconBgClass}`}>{icon}</div>
    </div>
    {/* Primary metric value and unit label */}
    <div className="mt-4 flex items-baseline gap-2 flex-wrap">
      <span className="text-3xl font-black text-slate-900 font-mono">{primaryValue}</span>
      <span className="text-sm font-bold text-slate-600">{unitLabel}</span>
    </div>
    <p className="text-xs text-slate-600 mt-2">{caption}</p>
  </div>
);

/**
 * Renders an accessible WCAG 2.2 AA status pill summarising a session's RepairMonitor sync state.
 */
function renderRepairMonitorBadge(
  isTest: boolean | undefined,
  sync: SessionRepairMonitorSummary | undefined
): React.ReactNode {
  if (isTest) {
    return (
      <span className="inline-block px-2 py-0.5 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-[11px] font-bold">
        Excluded (Test)
      </span>
    );
  }
  if (!sync) {
    return (
      <span className="inline-block px-2 py-0.5 rounded-lg bg-slate-100 text-slate-700 border border-slate-200 text-[11px] font-bold">
        Not Synced
      </span>
    );
  }

  if (sync.status === 'RUNNING') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-blue-100 text-blue-900 border border-blue-300 text-[11px] font-bold">
        <RefreshCw className="h-3 w-3 animate-spin" aria-hidden="true" />
        Syncing...
      </span>
    );
  }

  if (sync.status === 'PARTIAL_FAILURE' || sync.failedCount > 0) {
    return (
      <span
        title={sync.lastError || `${sync.failedCount} item(s) failed`}
        className="inline-block px-2 py-0.5 rounded-lg bg-rose-100 text-rose-950 border border-rose-300 text-[11px] font-bold"
      >
        Failed ({sync.failedCount}) • Sent ({sync.syncedCount + sync.draftCount})
      </span>
    );
  }

  if (sync.status === 'DRY_RUN_COMPLETED') {
    return (
      <span className="inline-block px-2 py-0.5 rounded-lg bg-blue-50 text-blue-900 border border-blue-200 text-[11px] font-bold">
        Dry-Run Valid
      </span>
    );
  }

  if (sync.draftCount > 0 && sync.syncedCount === 0) {
    return (
      <span className="inline-block px-2 py-0.5 rounded-lg bg-sky-100 text-sky-950 border border-sky-300 text-[11px] font-bold">
        Drafts ({sync.draftCount})
      </span>
    );
  }

  const totalPublished = sync.syncedCount + sync.draftCount;
  const deferredSuffix =
    sync.deferredTakenHomeCount > 0
      ? ` • ${sync.deferredTakenHomeCount} Deferred`
      : '';
  return (
    <span className="inline-block px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-950 border border-emerald-300 text-[11px] font-bold">
      Synced ({totalPublished}){deferredSuffix}
    </span>
  );
}

/** Props for a single row in the Monthly Session Archive table. */
interface SessionArchiveRowProps {
  item: SessionAnalytics;
  isAdmin: boolean;
  isUpdating: boolean;
  isSyncingRepairMonitor: boolean;
  repairMonitorConfigured: boolean;
  repairMonitorMode: RepairMonitorMode;
  onToggleTestStatus: (item: SessionAnalytics) => void;
  onRunRepairMonitor: (
    item: SessionAnalytics,
    options: { dryRun: boolean; retryFailedOnly?: boolean }
  ) => void;
}

/**
 * Renders a single session row in the Monthly Session Archive table.
 */
const SessionArchiveRow: React.FC<SessionArchiveRowProps> = ({
  item,
  isAdmin,
  isUpdating,
  isSyncingRepairMonitor,
  repairMonitorConfigured,
  repairMonitorMode,
  onToggleTestStatus,
  onRunRepairMonitor,
}) => {
  const hasFailures = (item.repairMonitorSync?.failedCount ?? 0) > 0;
  const canLiveSync =
    repairMonitorConfigured && !item.isTest && repairMonitorMode !== 'DISABLED';

  return (
    // Highlight test session rows with a soft amber tint
    <tr
      className={`transition-colors ${
        item.isTest
          ? 'bg-amber-50/40 text-slate-600 hover:bg-amber-50/70'
          : 'hover:bg-slate-50'
      }`}
    >
      {/* Session date, name, and optional TEST session badge */}
      <td className="py-3.5 px-4 font-mono text-xs text-slate-600">{item.date}</td>
      <td className="py-3.5 px-4 font-bold text-slate-900">
        <span>{item.sessionName}</span>
        {item.isTest && (
          <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-300 font-black text-[10px] uppercase tracking-wider">
            TEST
          </span>
        )}
      </td>
      {/* Item counts, success rate, and weight diverted */}
      <td className="py-3.5 px-4">{item.totalItems}</td>
      <td className="py-3.5 px-4 text-emerald-700 font-bold">{item.repairedCount}</td>
      <td className="py-3.5 px-4 font-bold">{item.successRatePercent}%</td>
      <td className="py-3.5 px-4 font-mono">{item.totalWeightDivertedKg} kg</td>
      {/* Logged repair hours, total volunteer hours (attendees × session length), attendance, and PAT fail rate */}
      <td className="py-3.5 px-4 font-mono">
        {Math.round(((item.totalRepairTimeMinutes || 0) / 60) * 10) / 10} hrs
      </td>
      <td className="py-3.5 px-4 font-mono font-bold text-indigo-800">
        {resolveSessionVolunteerHours(item)} hrs
      </td>
      <td className="py-3.5 px-4 font-mono">{item.volunteerCount ?? 0}</td>
      <td className="py-3.5 px-4 text-xs font-mono">
        {item.patFailureRatePercent ? `${item.patFailureRatePercent}%` : '0%'}
      </td>
      {/* Organiser RepairMonitor sync status column */}
      {isAdmin && (
        <td className="py-3.5 px-4 whitespace-nowrap">
          {renderRepairMonitorBadge(item.isTest, item.repairMonitorSync)}
        </td>
      )}
      {/* Organiser actions: Dry-Run, Sync/Retry, and Test/Official classification */}
      {isAdmin && (
        <td className="py-3.5 px-4 text-right whitespace-nowrap">
          <div className="inline-flex items-center justify-end gap-1.5">
            {repairMonitorConfigured && !item.isTest && (
              <button
                type="button"
                disabled={isSyncingRepairMonitor || isUpdating}
                onClick={() => onRunRepairMonitor(item, { dryRun: true })}
                className="px-2.5 py-1 rounded-lg text-xs font-bold border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 transition-colors disabled:opacity-50"
              >
                {isSyncingRepairMonitor ? 'Running...' : 'Dry-Run'}
              </button>
            )}
            {canLiveSync && repairMonitorMode !== 'DRY_RUN' && (
              <button
                type="button"
                disabled={isSyncingRepairMonitor || isUpdating}
                onClick={() =>
                  onRunRepairMonitor(item, {
                    dryRun: false,
                    retryFailedOnly: hasFailures,
                  })
                }
                className="px-2.5 py-1 rounded-lg text-xs font-bold border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 transition-colors disabled:opacity-50"
              >
                {hasFailures ? 'Retry Failed' : 'Sync'}
              </button>
            )}
            <button
              type="button"
              disabled={isUpdating || isSyncingRepairMonitor}
              onClick={() => onToggleTestStatus(item)}
              className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors disabled:opacity-50 ${
                item.isTest
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                  : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
              }`}
            >
              {item.isTest ? 'Mark as Official' : 'Mark as Test'}
            </button>
          </div>
        </td>
      )}
    </tr>
  );
};

/**
 * Station 5: Community Impact & Repair Reports View.
 * Coordinates cumulative official KPI cards, category breakdown bars, RepairMonitor
 * integration controls, and the Monthly Session Archive table.
 */
export const ReportsView: React.FC<ReportsViewProps> = ({
  systemSettings = null,
}) => {
  // Check organiser status to enable RepairMonitor settings and session classification
  const { isAdmin } = useAuth();
  const [analyticsList, setAnalyticsList] = useState<SessionAnalytics[]>([]);
  const [loading, setLoading] = useState(true);
  // Toggle whether test sessions are shown in the Monthly Session Archive table
  const [showTestSessions, setShowTestSessions] = useState(false);
  const [updatingSessionId, setUpdatingSessionId] = useState<string | null>(null);

  // RepairMonitor runtime state hydrated from systemSettings with optimistic updates
  const [rmConfigured, setRmConfigured] = useState<boolean>(
    Boolean(systemSettings?.repairMonitorConfigured)
  );
  const [rmUsername, setRmUsername] = useState<string | undefined>(
    systemSettings?.repairMonitorUsername
  );
  const [rmCafeNumber, setRmCafeNumber] = useState<string | undefined>(
    systemSettings?.repairMonitorCafeNumber
  );
  const [rmMode, setRmMode] = useState<RepairMonitorMode>(
    systemSettings?.repairMonitorMode ?? 'DISABLED'
  );
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [updatingMode, setUpdatingMode] = useState(false);
  const [syncingSessionId, setSyncingSessionId] = useState<string | null>(null);
  const [rmFeedback, setRmFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Keep local RepairMonitor settings synchronised when live systemSettings updates
  useEffect(() => {
    if (!systemSettings) return;
    setRmConfigured(Boolean(systemSettings.repairMonitorConfigured));
    setRmUsername(systemSettings.repairMonitorUsername);
    setRmCafeNumber(systemSettings.repairMonitorCafeNumber);
    setRmMode(systemSettings.repairMonitorMode ?? 'DISABLED');
  }, [systemSettings]);

  useEffect(() => {
    // Load all finalized session analytics snapshots on mount
    async function loadData() {
      try {
        const data = await listAllAnalytics();
        setAnalyticsList(data);
      } catch (err) {
        // Log analytics fetch error without crashing the dashboard
        console.error('Error loading analytics:', err);
      } finally {
        setLoading(false);
      }
    }
    loadData();
  }, []);

  // Official analytics strictly exclude test/rehearsal sessions from KPIs and grant exports
  const officialAnalytics = filterAnalyticsForReporting(analyticsList, false);
  // Archive table rows respect the "Show Test Sessions" toggle
  const visibleAnalytics = filterAnalyticsForReporting(analyticsList, showTestSessions);
  const testSessionCount = analyticsList.filter((a) => Boolean(a.isTest)).length;

  // Compute cumulative community impact metrics strictly across official sessions
  const totals = computeOfficialImpactTotals(officialAnalytics);
  const overallSuccessRate =
    totals.totalItems > 0 ? Math.round((totals.repairedCount / totals.totalItems) * 100) : 0;
  const sessionWord = officialAnalytics.length === 1 ? 'session' : 'sessions';

  // Export strictly official session analytics to a grant-ready CSV download
  const handleExportCsv = () => {
    const csv = exportAnalyticsToCsv(officialAnalytics);
    triggerCsvDownload(
      csv,
      `${cafeConfig.cafeName.toLowerCase().replace(/\s+/g, '-')}-impact-report.csv`
    );
  };

  // Allow an authenticated organiser to retroactively mark a session as Test or Official
  const handleToggleTestStatus = async (item: SessionAnalytics) => {
    const nextIsTest = !item.isTest;
    const promptMsg = nextIsTest
      ? `Mark "${item.sessionName}" as a TEST session? It will be excluded from cumulative impact totals and grant CSV exports.`
      : `Mark "${item.sessionName}" as an OFFICIAL session? Its metrics will be included in cumulative impact totals and grant CSV exports.`;
    if (!confirm(promptMsg)) return;

    // Persist the updated isTest flag to both sessions/{id} and analytics/{id}
    setUpdatingSessionId(item.sessionId);
    try {
      await setSessionTestStatus(item.sessionId, nextIsTest);
      setAnalyticsList((prev) =>
        prev.map((a) => (a.sessionId === item.sessionId ? { ...a, isTest: nextIsTest } : a))
      );
      // Automatically keep test sessions visible when an organiser marks an official session as test
      if (nextIsTest) {
        setShowTestSessions(true);
      }
    } catch (err: unknown) {
      // Display error alert if updating test status fails
      const message = err instanceof Error ? err.message : 'Failed to update session test status';
      alert(message);
    } finally {
      setUpdatingSessionId(null);
    }
  };

  // Update runtime RepairMonitor submission mode in settings/system
  const handleModeChange = async (e: React.ChangeEvent<HTMLSelectElement>) => {
    const nextMode = e.target.value as RepairMonitorMode;
    const prevMode = rmMode;
    setRmMode(nextMode);
    setUpdatingMode(true);
    setRmFeedback(null);

    try {
      await updateRepairMonitorMode(nextMode);
      setRmFeedback({
        type: 'success',
        text: `RepairMonitor submission mode updated to ${nextMode}.`,
      });
    } catch (err: unknown) {
      setRmMode(prevMode);
      const message =
        err instanceof Error ? err.message : 'Failed to update RepairMonitor mode.';
      setRmFeedback({ type: 'error', text: message });
    } finally {
      setUpdatingMode(false);
    }
  };

  // Trigger a per-session Dry-Run, full Sync, or Retry Failed call via the Callable API shim
  const handleRunRepairMonitor = async (
    item: SessionAnalytics,
    options: { dryRun: boolean; retryFailedOnly?: boolean }
  ) => {
    if (!options.dryRun) {
      const actionDesc =
        rmMode === 'SAVE_DRAFT'
          ? 'submit eligible repairs as DRAFTS (Outstanding Repairs queue)'
          : 'COMPLETE and publish eligible repairs';
      if (
        !confirm(
          `Ready to ${actionDesc} on repairmonitor.org for "${item.sessionName}" (${item.date})?`
        )
      ) {
        return;
      }
    }

    setSyncingSessionId(item.sessionId);
    setRmFeedback(null);

    try {
      const res = await triggerRepairMonitorSync({
        sessionId: item.sessionId,
        modeOverride: options.dryRun
          ? 'DRY_RUN'
          : rmMode === 'DISABLED'
            ? 'SAVE_DRAFT'
            : rmMode,
        retryFailedOnly: options.retryFailedOnly,
      });

      setAnalyticsList((prev) =>
        prev.map((a) =>
          a.sessionId === item.sessionId
            ? { ...a, repairMonitorSync: res.summary }
            : a
        )
      );

      const s = res.summary;
      if (options.dryRun) {
        setRmFeedback({
          type: s.failedCount > 0 ? 'error' : 'success',
          text: `Dry-Run for "${item.sessionName}": ${s.failedCount} validation error(s), ${s.deferredTakenHomeCount} deferred Taken Home, ${s.skippedCount} unassessed walk-aways skipped (zero POSTs sent).`,
        });
      } else {
        setRmFeedback({
          type: s.failedCount > 0 ? 'error' : 'success',
          text: `RepairMonitor sync for "${item.sessionName}": ${s.syncedCount} completed, ${s.draftCount} saved as draft, ${s.failedCount} failed, ${s.deferredTakenHomeCount} deferred Taken Home.`,
        });
      }
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'RepairMonitor request failed.';
      setRmFeedback({ type: 'error', text: message });
    } finally {
      setSyncingSessionId(null);
    }
  };

  // Sort categories by highest item volume first
  const categoryEntries = Object.entries(totals.categories).sort((a, b) => b[1] - a[1]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 my-6 space-y-8">
      {/* RepairMonitor Credentials Modal (Organisers Only) */}
      {isAdmin && (
        <RepairMonitorSettingsModal
          isOpen={isSettingsModalOpen}
          configured={rmConfigured}
          currentUsername={rmUsername}
          currentCafeNumber={rmCafeNumber}
          currentMode={rmMode}
          onClose={() => setIsSettingsModalOpen(false)}
          onUpdated={(next) => {
            setRmConfigured(next.configured);
            setRmUsername(next.username);
            setRmCafeNumber(next.cafeNumber);
            setRmMode(next.mode);
          }}
        />
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          {/* Page title and icon */}
          <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2">
            <BarChart3 className="h-7 w-7 text-emerald-700" />
            Community Impact &amp; Repair Reports
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            Real-time reporting and environmental metrics for {cafeConfig.cafeName}
          </p>
        </div>

        {/* Grant reporting CSV export button (exports official sessions only) */}
        <button
          onClick={handleExportCsv}
          disabled={officialAnalytics.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-700 text-white font-bold text-sm hover:bg-emerald-800 active:bg-emerald-900 transition-colors shadow-sm disabled:opacity-40"
        >
          <Download className="h-4 w-4" /> Export CSV for Grants
        </button>
      </div>

      {/* Cumulative Impact Cards (strictly official sessions) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KpiMetricCard
          label="Landfill Diverted"
          labelColorClass="text-emerald-800"
          iconBgClass="bg-emerald-50 text-emerald-700"
          icon={<Leaf className="h-5 w-5" aria-hidden="true" />}
          primaryValue={totals.weightKg}
          unitLabel="kg e-waste"
          caption="Estimated electronic & mechanical waste saved from landfill"
        />
        {/* Repair Success Rate Card */}
        <KpiMetricCard
          label="Success Rate"
          labelColorClass="text-blue-800"
          iconBgClass="bg-blue-50 text-blue-700"
          icon={<CheckCircle2 className="h-5 w-5" aria-hidden="true" />}
          primaryValue={`${overallSuccessRate}%`}
          unitLabel={`(${totals.repairedCount} / ${totals.totalItems} items)`}
          caption="Items restored to working order or given partial repair"
        />
        {/* Total Attendee Volunteer Hours Card (Issue #42) */}
        <KpiMetricCard
          label="Total Volunteer Hours"
          labelColorClass="text-indigo-800"
          iconBgClass="bg-indigo-50 text-indigo-700"
          icon={<Users className="h-5 w-5" aria-hidden="true" />}
          primaryValue={totals.totalVolunteerHours}
          unitLabel="hours"
          caption={`Attending volunteers × session length across ${officialAnalytics.length} ${sessionWord}`}
        />
        {/* Active Bench Repair Hours Card (Issue #42) */}
        <KpiMetricCard
          label="Repair Hours"
          labelColorClass="text-purple-800"
          iconBgClass="bg-purple-50 text-purple-700"
          icon={<Clock className="h-5 w-5" aria-hidden="true" />}
          primaryValue={totals.repairHours}
          unitLabel="hours"
          caption={`Logged bench repair time across ${officialAnalytics.length} ${sessionWord}`}
        />
        {/* Electrical Safety Screenings Card */}
        <KpiMetricCard
          label="PAT Screenings"
          labelColorClass="text-amber-800"
          iconBgClass="bg-amber-50 text-amber-700"
          icon={<Zap className="h-5 w-5" aria-hidden="true" />}
          primaryValue={totals.patTested}
          unitLabel="appliances"
          caption="Class I & II 240V mains safety checks completed"
        />
      </div>

      {/* Category Breakdown Chart Card */}
      {categoryEntries.length > 0 && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6">
          <h3 className="text-lg font-black text-slate-900 mb-4 flex items-center gap-2">
            <PieChart className="h-5 w-5 text-slate-600" />
            Repairs by Item Category
          </h3>
          {/* Horizontal progress bars for each item category */}
          <div className="space-y-3">
            {categoryEntries.map(([cat, count]) => {
              const pct = totals.totalItems > 0 ? Math.round((count / totals.totalItems) * 100) : 0;
              return (
                <div key={cat} className="space-y-1">
                  {/* Category name and item count label */}
                  <div className="flex justify-between text-xs font-bold text-slate-700">
                    <span>{cat}</span>
                    <span>
                      {count} items ({pct}%)
                    </span>
                  </div>
                  {/* Proportional progress bar */}
                  <div
                    role="progressbar"
                    aria-valuenow={pct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${cat} share of items: ${pct}%`}
                    className="h-3 w-full bg-slate-100 rounded-full overflow-hidden"
                  >
                    <div
                      className="h-full bg-emerald-600 rounded-full transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Organiser RepairMonitor.org Integration Controls */}
      {isAdmin && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-6 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                  <Globe className="h-5 w-5 text-emerald-700" aria-hidden="true" />
                  RepairMonitor.org Automated Submissions
                </h3>
                {rmConfigured ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-950 text-xs font-bold">
                    Connected: {rmUsername || 'Configured'}
                    {rmCafeNumber ? ` (Café #${rmCafeNumber})` : ''}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-300 text-slate-700 text-xs font-bold">
                    Not Configured
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600">
                Automatically submits eligible repair outcomes in the background when an official session is finalised.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <label
                  htmlFor="reports-repairmonitor-mode"
                  className="text-xs font-bold text-slate-700 whitespace-nowrap"
                >
                  Auto-Sync Mode:
                </label>
                <select
                  id="reports-repairmonitor-mode"
                  disabled={!rmConfigured || updatingMode}
                  value={rmMode}
                  onChange={handleModeChange}
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 disabled:opacity-50"
                >
                  <option value="DISABLED">Disabled</option>
                  <option value="DRY_RUN">Dry-Run Only (Validate, Zero Posts)</option>
                  <option value="SAVE_DRAFT">Save Draft (Outstanding Repairs Queue)</option>
                  <option value="COMPLETE_REPAIR">Complete Repair (Publish Live)</option>
                </select>
              </div>

              <button
                type="button"
                onClick={() => setIsSettingsModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 transition-colors"
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                {rmConfigured ? 'Manage Credentials' : 'Configure Credentials'}
              </button>
            </div>
          </div>

          {rmFeedback && (
            <div
              role={rmFeedback.type === 'error' ? 'alert' : 'status'}
              className={`p-3.5 rounded-2xl border text-xs font-semibold flex items-start justify-between gap-2 ${
                rmFeedback.type === 'error'
                  ? 'bg-rose-50 border-rose-300 text-rose-950'
                  : 'bg-emerald-50 border-emerald-300 text-emerald-950'
              }`}
            >
              <div className="flex items-start gap-2">
                {rmFeedback.type === 'error' ? (
                  <AlertTriangle
                    className="h-4 w-4 text-rose-700 flex-shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                ) : (
                  <CheckCircle2
                    className="h-4 w-4 text-emerald-700 flex-shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                )}
                <span>{rmFeedback.text}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss RepairMonitor status message"
                onClick={() => setRmFeedback(null)}
                className="p-1 rounded-lg hover:bg-black/5"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Historical Sessions Archive Table */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-sm overflow-hidden p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          {/* Archive table title */}
          <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
            <Calendar className="h-5 w-5 text-slate-500" aria-hidden="true" />
            Monthly Session Archive
          </h3>

          {/* Organiser toggle button to reveal or hide test sessions in the archive table */}
          {isAdmin && (testSessionCount > 0 || showTestSessions) && (
            <button
              type="button"
              aria-pressed={showTestSessions}
              onClick={() => setShowTestSessions((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                showTestSessions
                  ? 'bg-amber-100 border-amber-300 text-amber-900'
                  : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100'
              }`}
            >
              {/* Amber flask icon and live test session count */}
              <FlaskConical className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
              {showTestSessions
                ? `Hide Test Sessions (${testSessionCount})`
                : `Show Test Sessions (${testSessionCount})`}
            </button>
          )}
        </div>

        {loading ? (
          <div className="py-8 text-center text-slate-600 text-sm">
            Loading session impact reports...
          </div>
        ) : visibleAnalytics.length === 0 ? (
          <div className="py-12 text-center text-slate-600 text-sm">
            {/* Empty state icon and helper text */}
            <Layers className="h-10 w-10 text-slate-300 mx-auto mb-3" aria-hidden="true" />
            {analyticsList.length === 0
              ? 'No finalised sessions found yet. Once a session is closed and finalised at the Front Desk, its aggregated metrics and environmental savings will appear here.'
              : `No official finalised sessions found yet (${testSessionCount} test session${testSessionCount === 1 ? ' is' : 's are'} hidden from official impact metrics).`}
          </div>
        ) : (
          <div className="overflow-x-auto">
            {/* Archived sessions table */}
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-600 uppercase tracking-wider">
                <tr>
                  {/* Column headers for session metrics */}
                  <th scope="col" className="py-3 px-4">Session Date</th>
                  <th scope="col" className="py-3 px-4">Session Name</th>
                  <th scope="col" className="py-3 px-4">Total Items</th>
                  <th scope="col" className="py-3 px-4">Repaired</th>
                  <th scope="col" className="py-3 px-4">Success Rate</th>
                  <th scope="col" className="py-3 px-4">Weight Diverted</th>
                  <th scope="col" className="py-3 px-4">Repair Hours</th>
                  <th scope="col" className="py-3 px-4">Total Volunteer Hours</th>
                  {/* Additional column headers for attendance, PAT failure rate, RepairMonitor, and admin actions */}
                  <th scope="col" className="py-3 px-4">Attending Volunteers</th>
                  <th scope="col" className="py-3 px-4">PAT Fail Rate</th>
                  {isAdmin && <th scope="col" className="py-3 px-4">RepairMonitor</th>}
                  {isAdmin && <th scope="col" className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              {/* Archived session rows */}
              <tbody className="divide-y divide-slate-100 font-medium">
                {visibleAnalytics.map((a) => (
                  <SessionArchiveRow
                    key={a.sessionId}
                    item={a}
                    isAdmin={isAdmin}
                    isUpdating={updatingSessionId === a.sessionId}
                    isSyncingRepairMonitor={syncingSessionId === a.sessionId}
                    repairMonitorConfigured={rmConfigured}
                    repairMonitorMode={rmMode}
                    onToggleTestStatus={handleToggleTestStatus}
                    onRunRepairMonitor={handleRunRepairMonitor}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

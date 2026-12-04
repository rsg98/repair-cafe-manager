/**
 * @file syncRepairMonitorArgs.ts
 *
 * Pure CLI argument parser for the `sync-repairmonitor` historical backfill and
 * maintenance utility.
 *
 * Architectural Note: Mirrored identically between `src/utils/syncRepairMonitorArgs.ts`
 * and `functions/src/scripts/syncRepairMonitorArgs.ts` with zero external imports.
 */

export type SyncRepairMonitorCommand = 'list' | 'sync-session' | 'sync-all' | 'help';
export type SyncRepairMonitorCliMode = 'DRY_RUN' | 'SAVE_DRAFT' | 'COMPLETE_REPAIR';

export interface SyncRepairMonitorCliOptions {
  command: SyncRepairMonitorCommand;
  sessionId?: string;
  mode: SyncRepairMonitorCliMode;
  dryRun: boolean;
  confirm: boolean;
  retryFailedOnly: boolean;
  forceResync: boolean;
  projectId?: string;
}

function validateSafeArg(
  value: string | undefined,
  flagName: string,
  placeholder: string
): string {
  if (!value || !value.trim() || value.trim().startsWith('-')) {
    throw new Error(`Missing required ${placeholder} argument after "${flagName}".`);
  }
  const trimmed = value.trim();
  if (trimmed.includes('/') || /\s/.test(trimmed)) {
    throw new Error(
      `Invalid ${placeholder} "${trimmed}" for "${flagName}": must not contain "/" or whitespace.`
    );
  }
  return trimmed;
}

function parseModeValue(raw: string | undefined): SyncRepairMonitorCliMode {
  if (!raw || !raw.trim() || raw.trim().startsWith('-')) {
    throw new Error(
      'Missing required mode argument after "--mode" (expected DRY_RUN, SAVE_DRAFT, or COMPLETE_REPAIR).'
    );
  }
  const upper = raw.trim().toUpperCase();
  if (
    upper === 'DRY_RUN' ||
    upper === 'SAVE_DRAFT' ||
    upper === 'COMPLETE_REPAIR'
  ) {
    return upper;
  }
  throw new Error(
    `Invalid mode "${raw}" for "--mode": expected DRY_RUN, SAVE_DRAFT, or COMPLETE_REPAIR.`
  );
}

/**
 * Parses CLI arguments (excluding `node` and script path) into a validated
 * {@link SyncRepairMonitorCliOptions} structure.
 *
 * Defaults safely to `dryRun: true` (`mode: 'DRY_RUN'`) unless `--confirm` is passed.
 */
export function parseSyncRepairMonitorArgs(
  argv: readonly string[]
): SyncRepairMonitorCliOptions {
  const tokens = argv.map((t) => t.trim()).filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return {
      command: 'help',
      mode: 'DRY_RUN',
      dryRun: true,
      confirm: false,
      retryFailedOnly: false,
      forceResync: false,
    };
  }

  let command: SyncRepairMonitorCommand | null = null;
  let sessionId: string | undefined;
  let explicitMode: SyncRepairMonitorCliMode | null = null;
  let explicitDryRun = false;
  let confirm = false;
  let retryFailedOnly = false;
  let forceResync = false;
  let projectId: string | undefined;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    switch (token) {
      case '--help':
      case '-h':
      case 'help':
        command = 'help';
        break;
      case '--list':
      case 'list':
        if (command && command !== 'list') {
          throw new Error(`Conflicting CLI commands: "${command}" and "list".`);
        }
        command = 'list';
        break;
      case '--session':
        if (command && command !== 'sync-session') {
          throw new Error(`Conflicting CLI commands: "${command}" and "--session".`);
        }
        command = 'sync-session';
        sessionId = validateSafeArg(tokens[++i], '--session', '<sessionId>');
        break;
      case '--all':
        if (command && command !== 'sync-all') {
          throw new Error(`Conflicting CLI commands: "${command}" and "--all".`);
        }
        command = 'sync-all';
        break;
      case '--mode':
        explicitMode = parseModeValue(tokens[++i]);
        break;
      case '--dry-run':
        explicitDryRun = true;
        break;
      case '--confirm':
        confirm = true;
        break;
      case '--retry-failed':
        retryFailedOnly = true;
        break;
      case '--force':
        forceResync = true;
        break;
      case '--project':
        projectId = validateSafeArg(tokens[++i], '--project', '<projectId>');
        break;
      default:
        throw new Error(`Unrecognised CLI argument "${token}". Use --help for usage.`);
    }
  }

  if (!command) {
    throw new Error(
      'Missing command: specify --list, --session <sessionId>, --all, or --help.'
    );
  }

  if (explicitDryRun && confirm) {
    throw new Error('Cannot pass both --dry-run and --confirm in the same command.');
  }

  // Enforce safe default: unless --confirm is explicitly supplied, always run DRY_RUN
  let effectiveMode: SyncRepairMonitorCliMode = 'DRY_RUN';
  if (confirm) {
    effectiveMode = explicitMode ?? 'SAVE_DRAFT';
    if (effectiveMode === 'DRY_RUN') {
      return {
        command,
        sessionId,
        mode: 'DRY_RUN',
        dryRun: true,
        confirm: false,
        retryFailedOnly,
        forceResync,
        projectId,
      };
    }
  }

  return {
    command,
    sessionId,
    mode: effectiveMode,
    dryRun: !confirm,
    confirm,
    retryFailedOnly,
    forceResync,
    projectId,
  };
}

import { CONFIG } from './config.js';
import type {
  EvaluateStatusChangeParams,
  EvaluationDiagnostics,
  EvaluationResult,
  LambdaState,
  NormalizedServerStatus,
  StatusChange,
  StatusChangeCause,
} from './types.js';

/**
 * Normalizes a systemd ActiveState value (e.g. 'active', 'inactive', 'failed',
 * 'activating', 'deactivating') into a binary monitor status ('active' | 'inactive').
 */
function normalizeServerStatus(status?: string): NormalizedServerStatus | undefined {
  if (!status) {
    return undefined;
  }
  return status === 'active' ? 'active' : 'inactive';
}

/**
 * Evaluates the status of the agent against the current Lambda state.
 * Determines if a notification should be sent and returns the updated state.
 *
 * @param params - Parameters for evaluation including agentState, lambdaState, secrets, and now timestamp
 * @returns Object with shouldNotify, updatedLambdaState, messageContent, changes, and diagnostics
 */
export function evaluateStatusChange({
  agentState = {},
  lambdaState = {},
  secrets = {},
  now = Date.now(),
}: EvaluateStatusChangeParams = {}): EvaluationResult {
  const {
    ipAddress: agentIp,
    status: agentStatus,
    currentVersion: agentVersion,
    lastBackupTimestamp: agentLastBackupTimestamp,
    updatedTimestamp: agentUpdateTimestamp,
  } = agentState;
  const {
    ipAddress: lambdaIp,
    status: lambdaStatus,
    currentVersion: lambdaVersion,
    lastBackupTimestamp: lambdaLastBackupTimestamp,
  } = lambdaState;

  const hasValidTimestamp = typeof agentUpdateTimestamp === 'number' && agentUpdateTimestamp > 0;
  const heartbeatAgeMs = hasValidTimestamp ? now - agentUpdateTimestamp : null;
  const updateTooOld = heartbeatAgeMs === null || heartbeatAgeMs > CONFIG.AGENT_TIMEOUT_MS;
  const normalizedLambdaStatus = normalizeServerStatus(lambdaStatus);
  const serverStatus = normalizeServerStatus(updateTooOld ? 'inactive' : agentStatus);

  const diagnostics: EvaluationDiagnostics = {
    hostReachable: !updateTooOld,
    heartbeat: {
      lastUpdatedAt: hasValidTimestamp ? new Date(agentUpdateTimestamp).toISOString() : null,
      ageMs: heartbeatAgeMs,
      timeoutMs: CONFIG.AGENT_TIMEOUT_MS,
      timedOut: updateTooOld,
    },
    status: {
      rawAgentStatus: agentStatus ?? null,
      effectiveStatus: serverStatus ?? null,
      previousLambdaStatus: normalizedLambdaStatus ?? null,
    },
  };

  const updatedLambdaState: LambdaState = {
    PK: CONFIG.STATUS_KEYS.LAMBDA,
    ipAddress: lambdaIp,
    status: normalizedLambdaStatus,
    currentVersion: lambdaVersion,
    lastBackupTimestamp: lambdaLastBackupTimestamp,
  };

  const messages: string[] = [];
  const changes: StatusChange[] = [];

  if (agentIp && agentIp !== lambdaIp) {
    const portString = secrets.port ? `:${secrets.port}` : '';
    const reason = `IP changed: ${lambdaIp ?? 'unknown'} -> ${agentIp}`;
    messages.push(`New Address: ${agentIp}${portString}\n-# ${reason}`);
    changes.push({
      type: 'ip_changed',
      from: lambdaIp ?? null,
      to: agentIp,
      reason,
    });
    updatedLambdaState.ipAddress = agentIp;
  }

  if (serverStatus && serverStatus !== normalizedLambdaStatus) {
    const statusMessage = serverStatus === 'active' ? '🟢 Up' : '🔴 Down';

    let cause: StatusChangeCause;
    let reason: string;

    if (serverStatus === 'active') {
      cause = 'service_active';
      reason = 'Valheim service is active';
    } else if (updateTooOld) {
      cause = 'heartbeat_timeout';
      reason = heartbeatAgeMs === null
        ? 'Missing agent heartbeat (host offline or agent not reporting)'
        : 'Agent heartbeat timed out (host offline or agent stopped reporting)';
    } else {
      cause = 'service_not_active';
      reason = `Valheim service is '${agentStatus}' (host reachable)`;
    }

    messages.push(`Server Status: ${statusMessage}\n-# ${reason}`);
    changes.push({
      type: 'status_changed',
      from: normalizedLambdaStatus ?? null,
      to: serverStatus,
      rawAgentStatus: agentStatus ?? null,
      cause,
      reason,
    });
    updatedLambdaState.status = serverStatus;
  }

  if (agentVersion && agentVersion !== lambdaVersion) {
    const reason = `Version changed: ${lambdaVersion ?? 'unknown'} -> ${agentVersion}`;
    messages.push(`Server was updated to version ${agentVersion}\n-# ${reason}`);
    changes.push({
      type: 'version_changed',
      from: lambdaVersion ?? null,
      to: agentVersion,
      reason,
    });
    updatedLambdaState.currentVersion = agentVersion;
  }

  // lambdaState.lastBackupTimestamp tracks the backup we last alerted on (for dedup),
  // not the latest backup overall, so it only updates when a missed-backup alert fires.
  if (agentLastBackupTimestamp) {
    const backupDiff = now - agentLastBackupTimestamp;
    const backupTooOld = backupDiff > CONFIG.MAX_BACKUP_AGE_MS;
    const alreadyNotified = lambdaLastBackupTimestamp === agentLastBackupTimestamp;

    if (backupTooOld && !alreadyNotified) {
      const hoursAgo = Math.floor(backupDiff / 1000 / 60 / 60);
      const thresholdHours = CONFIG.MAX_BACKUP_AGE_MS / 1000 / 60 / 60;
      const reason = `Backup overdue (${hoursAgo}h old, max ${thresholdHours}h)`;
      messages.push(`Missed backup - last backup was ${hoursAgo} hours ago\n-# ${reason}`);
      changes.push({
        type: 'missed_backup',
        lastBackupTimestamp: agentLastBackupTimestamp,
        hoursAgo,
        reason,
      });
      updatedLambdaState.lastBackupTimestamp = agentLastBackupTimestamp;
    }
  }

  if (messages.length === 0) {
    return {
      shouldNotify: false,
      updatedLambdaState: null,
      messageContent: null,
      changes,
      diagnostics,
    };
  }

  return {
    shouldNotify: true,
    updatedLambdaState,
    messageContent: `**Valheim Server Status Updates**\n${messages.join('\n')}`,
    changes,
    diagnostics,
  };
}

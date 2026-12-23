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
  const heartbeatAgeSeconds = heartbeatAgeMs !== null ? Math.round(heartbeatAgeMs / 1000) : null;
  const updateTooOld = heartbeatAgeMs === null || heartbeatAgeMs > CONFIG.AGENT_TIMEOUT_MS;
  const normalizedLambdaStatus = normalizeServerStatus(lambdaStatus);
  const serverStatus = normalizeServerStatus(updateTooOld ? 'inactive' : agentStatus);

  const diagnostics: EvaluationDiagnostics = {
    hostReachable: !updateTooOld,
    heartbeat: {
      lastUpdatedAt: hasValidTimestamp ? new Date(agentUpdateTimestamp).toISOString() : null,
      ageMs: heartbeatAgeMs,
      ageSeconds: heartbeatAgeSeconds,
      timeoutMs: CONFIG.AGENT_TIMEOUT_MS,
      timedOut: updateTooOld,
    },
    status: {
      rawAgentStatus: agentStatus ?? null,
      effectiveStatus: serverStatus ?? null,
      previousLambdaStatus: lambdaStatus ?? null,
      normalizedLambdaStatus: normalizedLambdaStatus ?? null,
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
    messages.push(`New Address: ${agentIp}${portString}`);
    changes.push({
      type: 'ip_changed',
      from: lambdaIp ?? null,
      to: agentIp,
      reason: `IP address changed from ${lambdaIp ?? 'unknown'} to ${agentIp}`,
    });
    updatedLambdaState.ipAddress = agentIp;
  }

  if (serverStatus && serverStatus !== normalizedLambdaStatus) {
    const statusMessage = serverStatus === 'active' ? '🟢 Up' : '🔴 Down';
    messages.push(`Server Status: ${statusMessage}`);

    let cause: StatusChangeCause;
    let reason: string;

    if (serverStatus === 'active') {
      cause = 'service_active';
      reason = `Valheim systemd service is 'active' with a fresh host heartbeat (${heartbeatAgeSeconds}s old) — server is up`;
    } else if (updateTooOld) {
      cause = 'heartbeat_timeout';
      reason = heartbeatAgeSeconds === null
        ? `No agent heartbeat timestamp found (last reported service status: '${agentStatus ?? 'unknown'}') — host may be offline or agent has not reported`
        : `Agent heartbeat timed out (${heartbeatAgeSeconds}s old, threshold ${CONFIG.AGENT_TIMEOUT_MS / 1000}s; last reported service status: '${agentStatus ?? 'unknown'}') — host may be offline or agent stopped reporting`;
    } else {
      cause = 'service_not_active';
      reason = `Valheim systemd service is '${agentStatus}' while host heartbeat is fresh (${heartbeatAgeSeconds}s old) — Valheim process stopped`;
    }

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
    messages.push(`Server was updated to version ${agentVersion}`);
    changes.push({
      type: 'version_changed',
      from: lambdaVersion ?? null,
      to: agentVersion,
      reason: `Server version changed from ${lambdaVersion ?? 'unknown'} to ${agentVersion}`,
    });
    updatedLambdaState.currentVersion = agentVersion;
  }

  if (agentLastBackupTimestamp) {
    const backupDiff = now - agentLastBackupTimestamp;
    const backupTooOld = backupDiff > CONFIG.MAX_BACKUP_AGE_MS;
    const alreadyNotified = lambdaLastBackupTimestamp === agentLastBackupTimestamp;

    if (backupTooOld && !alreadyNotified) {
      const hoursAgo = Math.floor(backupDiff / 1000 / 60 / 60);
      const thresholdHours = CONFIG.MAX_BACKUP_AGE_MS / 1000 / 60 / 60;
      messages.push(`Missed backup - last backup was ${hoursAgo} hours ago`);
      changes.push({
        type: 'missed_backup',
        lastBackupTimestamp: agentLastBackupTimestamp,
        hoursAgo,
        reason: `Latest backup is ${hoursAgo} hours old (threshold ${thresholdHours} hours)`,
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

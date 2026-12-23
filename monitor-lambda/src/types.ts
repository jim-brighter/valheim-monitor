export interface AgentState {
  PK?: string;
  ipAddress?: string;
  status?: string;
  currentVersion?: string | number;
  lastBackupTimestamp?: number;
  updatedTimestamp?: number;
  [key: string]: unknown;
}

export interface LambdaState {
  PK?: string;
  ipAddress?: string;
  status?: string;
  currentVersion?: string | number;
  lastBackupTimestamp?: number;
  [key: string]: unknown;
}

export interface MonitorSecrets {
  channel_id: string;
  token: string;
  user_agent?: string;
  port?: string | number;
  public_key?: string;
  [key: string]: unknown;
}

export interface EvaluateStatusChangeParams {
  agentState?: Partial<AgentState>;
  lambdaState?: Partial<LambdaState>;
  secrets?: Partial<MonitorSecrets>;
  now?: number;
}

export type NormalizedServerStatus = 'active' | 'inactive';

export type StatusChangeCause =
  | 'service_active'
  | 'service_not_active'
  | 'heartbeat_timeout';

export type StatusChange =
  | {
      type: 'ip_changed';
      from: string | null;
      to: string;
      reason: string;
    }
  | {
      type: 'status_changed';
      from: NormalizedServerStatus | null;
      to: NormalizedServerStatus;
      rawAgentStatus: string | null;
      cause: StatusChangeCause;
      reason: string;
    }
  | {
      type: 'version_changed';
      from: string | number | null;
      to: string | number;
      reason: string;
    }
  | {
      type: 'missed_backup';
      lastBackupTimestamp: number;
      hoursAgo: number;
      reason: string;
    };

export interface EvaluationDiagnostics {
  hostReachable: boolean;
  heartbeat: {
    lastUpdatedAt: string | null;
    ageMs: number | null;
    ageSeconds: number | null;
    timeoutMs: number;
    timedOut: boolean;
  };
  status: {
    rawAgentStatus: string | null;
    effectiveStatus: NormalizedServerStatus | null;
    previousLambdaStatus: string | null;
    normalizedLambdaStatus: NormalizedServerStatus | null;
  };
}

export interface EvaluationResult {
  shouldNotify: boolean;
  updatedLambdaState: LambdaState | null;
  messageContent: string | null;
  changes: StatusChange[];
  diagnostics: EvaluationDiagnostics;
}

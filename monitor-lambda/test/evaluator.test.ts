import { describe, expect, it } from 'vitest';
import { evaluateStatusChange } from '../src/evaluator.js';

describe('evaluateStatusChange', () => {
  const secrets = { port: 2456 };
  const now = 1_000_000_000;

  it('should not notify when server status and IP match and heartbeat is recent', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      updatedTimestamp: now - 30_000, // 30 seconds ago
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
    expect(result.updatedLambdaState).toBeNull();
    expect(result.messageContent).toBeNull();
  });

  it('should notify on IP address change', () => {
    const agentState = {
      ipAddress: '5.6.7.8',
      status: 'active',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('New Address: 5.6.7.8:2456');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '5.6.7.8',
      status: 'active',
    });
  });

  it('should notify when server status changes from active to inactive', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server Status: 🔴 Down');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '1.2.3.4',
      status: 'inactive',
    });
  });

  it('should notify when server status changes from inactive to active', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server Status: 🟢 Up');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '1.2.3.4',
      status: 'active',
    });
  });

  it('should notify both IP change and status change when both change', () => {
    const agentState = {
      ipAddress: '9.9.9.9',
      status: 'active',
      updatedTimestamp: now - 10_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('New Address: 9.9.9.9:2456');
    expect(result.messageContent).toContain('Server Status: 🟢 Up');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '9.9.9.9',
      status: 'active',
    });
  });

  it('should treat server as inactive if agent update is older than 5 minutes', () => {
    const staleTime = now - (6 * 60 * 1000); // 6 minutes ago
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      updatedTimestamp: staleTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server Status: 🔴 Down');
    expect(result.updatedLambdaState?.status).toBe('inactive');
  });

  it('should suppress repeated notifications if server is down due to stale heartbeat and lambda already knows it is inactive', () => {
    const staleTime = now - (6 * 60 * 1000);
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      updatedTimestamp: staleTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
  });

  it('should normalize non-active systemd states (e.g. failed) to inactive when notifying Down', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'failed',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server Status: 🔴 Down');
    expect(result.updatedLambdaState?.status).toBe('inactive');
  });

  it('should not notify again when transitioning between distinct non-active systemd states', () => {
    const firstDown = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'deactivating',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(firstDown.shouldNotify).toBe(true);
    expect(firstDown.messageContent).toContain('Server Status: 🔴 Down');
    expect(firstDown.updatedLambdaState?.status).toBe('inactive');

    for (const nextStatus of ['failed', 'inactive', 'activating', 'reloading']) {
      const subsequent = evaluateStatusChange({
        agentState: {
          ipAddress: '1.2.3.4',
          status: nextStatus,
          updatedTimestamp: now - 30_000,
        },
        lambdaState: firstDown.updatedLambdaState!,
        secrets,
        now,
      });

      expect(subsequent.shouldNotify).toBe(false);
      expect(subsequent.updatedLambdaState).toBeNull();
      expect(subsequent.messageContent).toBeNull();
    }
  });

  it('should not notify again when legacy lambdaState holds a non-active systemd state like failed', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'activating',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'failed',
      },
      secrets,
      now,
    });

    expect(result.shouldNotify).toBe(false);
    expect(result.updatedLambdaState).toBeNull();
    expect(result.messageContent).toBeNull();
  });

  it('should not notify again on heartbeat timeout when legacy lambdaState holds a non-active state', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'deactivating',
        updatedTimestamp: now - (6 * 60 * 1000),
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'deactivating',
      },
      secrets,
      now,
    });

    expect(result.shouldNotify).toBe(false);
  });

  it('should notify Up when recovering from a legacy non-active lambdaState', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'failed',
      },
      secrets,
      now,
    });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server Status: 🟢 Up');
    expect(result.updatedLambdaState?.status).toBe('active');
  });

  it('should notify when server version is updated', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.27',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server was updated to version 0.217.28');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    });
  });

  it('should notify version change alongside status and IP changes', () => {
    const agentState = {
      ipAddress: '5.6.7.8',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 10_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
      currentVersion: '0.217.27',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('New Address: 5.6.7.8:2456');
    expect(result.messageContent).toContain('Server Status: 🟢 Up');
    expect(result.messageContent).toContain('Server was updated to version 0.217.28');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '5.6.7.8',
      status: 'active',
      currentVersion: '0.217.28',
    });
  });

  it('should not notify when version, status, and IP all match', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
    expect(result.updatedLambdaState).toBeNull();
    expect(result.messageContent).toBeNull();
  });

  it('should notify and record currentVersion on first run when lambdaState has no currentVersion recorded', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Server was updated to version 0.217.28');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    });
  });

  it('should notify when backup is older than 26 hours', () => {
    const staleBackupTime = now - (27 * 60 * 60 * 1000); // 27 hours ago
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
      lastBackupTimestamp: staleBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('Missed backup - last backup was 27 hours ago');
    expect(result.updatedLambdaState?.lastBackupTimestamp).toBe(staleBackupTime);
  });

  it('should suppress repeated notifications when missed backup was already alerted', () => {
    const staleBackupTime = now - (27 * 60 * 60 * 1000);
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
      lastBackupTimestamp: staleBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      lastBackupTimestamp: staleBackupTime,
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
    expect(result.updatedLambdaState).toBeNull();
    expect(result.messageContent).toBeNull();
  });

  it('should not notify when backup is recent (< 26 hours)', () => {
    const recentBackupTime = now - (10 * 60 * 60 * 1000); // 10 hours ago
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
      lastBackupTimestamp: recentBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
  });

  it('should not notify when backup is 25 hours old (DST fall-back day)', () => {
    const dstBackupTime = now - (25 * 60 * 60 * 1000); // 25 hours ago
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
      lastBackupTimestamp: dstBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
  });

  it('should not notify when agent backup timestamp is 0 or undefined', () => {
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 30_000,
      lastBackupTimestamp: 0,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(false);
  });

  it('should notify missed backup alongside status and IP changes', () => {
    const staleBackupTime = now - (30 * 60 * 60 * 1000); // 30 hours ago
    const agentState = {
      ipAddress: '5.6.7.8',
      status: 'inactive',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 10_000,
      lastBackupTimestamp: staleBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('New Address: 5.6.7.8:2456');
    expect(result.messageContent).toContain('Server Status: 🔴 Down');
    expect(result.messageContent).toContain('Missed backup - last backup was 30 hours ago');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '5.6.7.8',
      status: 'inactive',
      currentVersion: '0.217.28',
      lastBackupTimestamp: staleBackupTime,
    });
  });

  it('should notify IP change even if missed backup was already alerted', () => {
    const staleBackupTime = now - (27 * 60 * 60 * 1000);
    const agentState = {
      ipAddress: '5.6.7.8',
      status: 'active',
      currentVersion: '0.217.28',
      updatedTimestamp: now - 10_000,
      lastBackupTimestamp: staleBackupTime,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      currentVersion: '0.217.28',
      lastBackupTimestamp: staleBackupTime,
    };

    const result = evaluateStatusChange({ agentState, lambdaState, secrets, now });

    expect(result.shouldNotify).toBe(true);
    expect(result.messageContent).toContain('New Address: 5.6.7.8:2456');
    expect(result.messageContent).not.toContain('Missed backup');
    expect(result.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '5.6.7.8',
      status: 'active',
      currentVersion: '0.217.28',
      lastBackupTimestamp: staleBackupTime,
    });
  });

  it('should return empty changes and healthy heartbeat diagnostics in steady state', () => {
    const updatedTimestamp = now - 30_000;
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual({
      hostReachable: true,
      heartbeat: {
        lastUpdatedAt: new Date(updatedTimestamp).toISOString(),
        ageMs: 30_000,
        timeoutMs: 5 * 60 * 1000,
        timedOut: false,
      },
      status: {
        rawAgentStatus: 'active',
        effectiveStatus: 'active',
        previousLambdaStatus: 'active',
      },
    });
  });

  it('should report service_not_active and hostReachable true when Valheim service stops with fresh heartbeat', () => {
    const updatedTimestamp = now - 30_000;
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'failed',
        updatedTimestamp,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.diagnostics.hostReachable).toBe(true);
    expect(result.diagnostics.status.rawAgentStatus).toBe('failed');
    expect(result.diagnostics.status.effectiveStatus).toBe('inactive');
    expect(result.changes.length).toBe(1);
    const change = result.changes[0];
    expect(change.type).toBe('status_changed');
    if (change.type === 'status_changed') {
      expect(change.from).toBe('active');
      expect(change.to).toBe('inactive');
      expect(change.rawAgentStatus).toBe('failed');
      expect(change.cause).toBe('service_not_active');
      expect(change.reason).toBe("Valheim service is 'failed' (host reachable)");
    }
  });

  it('should report heartbeat_timeout and hostReachable false when agent heartbeat is stale', () => {
    const staleTime = now - 6 * 60 * 1000;
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: staleTime,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.diagnostics.hostReachable).toBe(false);
    expect(result.diagnostics.heartbeat.timedOut).toBe(true);
    expect(result.diagnostics.heartbeat.ageMs).toBe(6 * 60 * 1000);
    expect(result.changes.length).toBe(1);
    const change = result.changes[0];
    expect(change.type).toBe('status_changed');
    if (change.type === 'status_changed') {
      expect(change.from).toBe('active');
      expect(change.to).toBe('inactive');
      expect(change.rawAgentStatus).toBe('active');
      expect(change.cause).toBe('heartbeat_timeout');
      expect(change.reason).toBe('Agent heartbeat timed out (host offline or agent stopped reporting)');
    }
  });

  it('should report heartbeat_timeout with null heartbeat metrics when updatedTimestamp is missing', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.diagnostics.hostReachable).toBe(false);
    expect(result.diagnostics.heartbeat).toEqual({
      lastUpdatedAt: null,
      ageMs: null,
      timeoutMs: 5 * 60 * 1000,
      timedOut: true,
    });
    expect(result.changes.length).toBe(1);
    const change = result.changes[0];
    expect(change.type).toBe('status_changed');
    if (change.type === 'status_changed') {
      expect(change.cause).toBe('heartbeat_timeout');
      expect(change.reason).toBe('Missing agent heartbeat (host offline or agent not reporting)');
    }
  });

  it('should report service_active and hostReachable true on recovery to active', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'inactive',
      },
      secrets,
      now,
    });

    expect(result.diagnostics.hostReachable).toBe(true);
    expect(result.changes.length).toBe(1);
    const change = result.changes[0];
    expect(change.type).toBe('status_changed');
    if (change.type === 'status_changed') {
      expect(change.from).toBe('inactive');
      expect(change.to).toBe('active');
      expect(change.cause).toBe('service_active');
      expect(change.reason).toBe('Valheim service is active');
    }
  });

  it('should record structured ip_changed, version_changed, and missed_backup entries', () => {
    const staleBackupTime = now - 30 * 60 * 60 * 1000;
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '5.6.7.8',
        status: 'active',
        currentVersion: 123456,
        updatedTimestamp: now - 10_000,
        lastBackupTimestamp: staleBackupTime,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        currentVersion: 123455,
      },
      secrets,
      now,
    });

    expect(result.changes.map((c) => c.type)).toEqual([
      'ip_changed',
      'version_changed',
      'missed_backup',
    ]);
    expect(result.changes[0]).toEqual({
      type: 'ip_changed',
      from: '1.2.3.4',
      to: '5.6.7.8',
      reason: 'IP changed: 1.2.3.4 -> 5.6.7.8',
    });
    expect(result.changes[1]).toEqual({
      type: 'version_changed',
      from: 123455,
      to: 123456,
      reason: 'Version changed: 123455 -> 123456',
    });
    expect(result.changes[2]).toEqual({
      type: 'missed_backup',
      lastBackupTimestamp: staleBackupTime,
      hoursAgo: 30,
      reason: 'Backup overdue (30h old, max 26h)',
    });
  });

  it('should format Discord subtext reason when Valheim service stops with fresh heartbeat', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'failed',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.messageContent).toBe(
      "**Valheim Server Status Updates**\nServer Status: 🔴 Down\n-# Valheim service is 'failed' (host reachable)"
    );
  });

  it('should format Discord subtext reason on heartbeat timeout', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: now - 6 * 60 * 1000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.messageContent).toBe(
      '**Valheim Server Status Updates**\nServer Status: 🔴 Down\n-# Agent heartbeat timed out (host offline or agent stopped reporting)'
    );
  });

  it('should format Discord subtext reason when heartbeat timestamp is missing', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
      secrets,
      now,
    });

    expect(result.messageContent).toBe(
      '**Valheim Server Status Updates**\nServer Status: 🔴 Down\n-# Missing agent heartbeat (host offline or agent not reporting)'
    );
  });

  it('should format Discord subtext reason on recovery to active', () => {
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'inactive',
      },
      secrets,
      now,
    });

    expect(result.messageContent).toBe(
      '**Valheim Server Status Updates**\nServer Status: 🟢 Up\n-# Valheim service is active'
    );
  });

  it('should pair each alert line with its inline Discord subtext reason for multiple changes', () => {
    const staleBackupTime = now - 27 * 60 * 60 * 1000;
    const result = evaluateStatusChange({
      agentState: {
        ipAddress: '5.6.7.8',
        status: 'active',
        currentVersion: 27032955,
        updatedTimestamp: now - 10_000,
        lastBackupTimestamp: staleBackupTime,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'inactive',
        currentVersion: 27032954,
      },
      secrets,
      now,
    });

    expect(result.messageContent).toBe([
      '**Valheim Server Status Updates**',
      'New Address: 5.6.7.8:2456',
      '-# IP changed: 1.2.3.4 -> 5.6.7.8',
      'Server Status: 🟢 Up',
      '-# Valheim service is active',
      'Server was updated to version 27032955',
      '-# Version changed: 27032954 -> 27032955',
      'Missed backup - last backup was 27 hours ago',
      '-# Backup overdue (27h old, max 26h)',
    ].join('\n'));
  });
});

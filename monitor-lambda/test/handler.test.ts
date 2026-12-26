import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockGetSecrets,
  mockFetchMonitorStatuses,
  mockSaveLambdaStatus,
  mockSendDiscordMessage,
} = vi.hoisted(() => ({
  mockGetSecrets: vi.fn(),
  mockFetchMonitorStatuses: vi.fn(),
  mockSaveLambdaStatus: vi.fn(),
  mockSendDiscordMessage: vi.fn(),
}));

vi.mock('../src/secrets.js', () => ({
  getSecrets: mockGetSecrets,
}));

vi.mock('../src/db.js', () => ({
  fetchMonitorStatuses: mockFetchMonitorStatuses,
  saveLambdaStatus: mockSaveLambdaStatus,
}));

vi.mock('../src/discord.js', () => ({
  sendDiscordMessage: mockSendDiscordMessage,
}));

import { handler } from '../src/handler.js';

describe('handler', () => {
  const secrets = {
    channel_id: 'chan_123',
    token: 'tok_abc',
    port: '2456',
  };

  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.TABLE_NAME = 'ValheimMonitorTable';
    mockGetSecrets.mockResolvedValue(secrets);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('throws error if TABLE_NAME environment variable is not defined', async () => {
    delete process.env.TABLE_NAME;
    await expect(handler()).rejects.toThrow('TABLE_NAME environment variable is not defined');
  });

  it('does not save status or send discord message when shouldNotify is false, and logs evaluation', async () => {
    const now = Date.now();
    const agentState = {
      ipAddress: '1.2.3.4',
      status: 'active',
      updatedTimestamp: now,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'active',
    };
    mockFetchMonitorStatuses.mockResolvedValueOnce({ agentState, lambdaState });

    await handler();

    expect(mockGetSecrets).toHaveBeenCalledTimes(1);
    expect(mockFetchMonitorStatuses).toHaveBeenCalledWith('ValheimMonitorTable');
    expect(mockSaveLambdaStatus).not.toHaveBeenCalled();
    expect(mockSendDiscordMessage).not.toHaveBeenCalled();

    expect(logSpy).toHaveBeenCalledTimes(1);
    const loggedRaw = logSpy.mock.calls[0][0] as string;
    expect(loggedRaw).not.toContain(secrets.token);
    const logged = JSON.parse(loggedRaw);
    expect(logged.event).toBe('monitor_evaluation');
    expect(logged.agentState).toEqual(agentState);
    expect(logged.lambdaState).toEqual(lambdaState);
    expect(logged.diagnostics.hostReachable).toBe(true);
    expect(logged.changes).toEqual([]);
    expect(logged.discordNotification).toEqual({
      willSend: false,
      reasons: ['No state changes detected'],
      messageContent: null,
    });
  });

  it('saves updated lambda status, posts discord message, and logs evaluation and dispatch when shouldNotify is true', async () => {
    const now = Date.now();
    const agentState = {
      ipAddress: '5.6.7.8',
      status: 'active',
      updatedTimestamp: now,
    };
    const lambdaState = {
      ipAddress: '1.2.3.4',
      status: 'inactive',
    };
    mockFetchMonitorStatuses.mockResolvedValueOnce({ agentState, lambdaState });

    await handler();

    expect(mockGetSecrets).toHaveBeenCalledTimes(1);
    expect(mockFetchMonitorStatuses).toHaveBeenCalledWith('ValheimMonitorTable');
    expect(mockSaveLambdaStatus).toHaveBeenCalledTimes(1);
    expect(mockSaveLambdaStatus).toHaveBeenCalledWith(
      'ValheimMonitorTable',
      expect.objectContaining({
        PK: 'lambda-status',
        ipAddress: '5.6.7.8',
        status: 'active',
      })
    );
    expect(mockSendDiscordMessage).toHaveBeenCalledTimes(1);
    expect(mockSendDiscordMessage).toHaveBeenCalledWith(
      secrets,
      [
        '**Valheim Server Status Updates**',
        'New Address: 5.6.7.8:2456',
        '-# IP changed: 1.2.3.4 -> 5.6.7.8',
        'Server Status: 🟢 Up',
        '-# Valheim service is active',
      ].join('\n')
    );

    expect(logSpy).toHaveBeenCalledTimes(2);
    const evalRaw = logSpy.mock.calls[0][0] as string;
    const sentRaw = logSpy.mock.calls[1][0] as string;
    expect(evalRaw).not.toContain(secrets.token);
    expect(sentRaw).not.toContain(secrets.token);

    const evalLog = JSON.parse(evalRaw);
    expect(evalLog.event).toBe('monitor_evaluation');
    expect(evalLog.discordNotification.willSend).toBe(true);
    expect(evalLog.discordNotification.reasons.length).toBe(2);
    expect(evalLog.discordNotification.messageContent).toContain('New Address: 5.6.7.8:2456');

    const sentLog = JSON.parse(sentRaw);
    expect(sentLog.event).toBe('discord_notification_sent');
    expect(sentLog.updatedLambdaState).toEqual({
      PK: 'lambda-status',
      ipAddress: '5.6.7.8',
      status: 'active',
    });
  });

  it('logs hostReachable true and service_not_active when Valheim systemd service stops', async () => {
    const now = Date.now();
    mockFetchMonitorStatuses.mockResolvedValueOnce({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'failed',
        updatedTimestamp: now - 30_000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
    });

    await handler();

    expect(mockSendDiscordMessage).toHaveBeenCalledWith(
      secrets,
      "**Valheim Server Status Updates**\nServer Status: 🔴 Down\n-# Valheim service is 'failed' (host reachable)"
    );

    const evalLog = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(evalLog.event).toBe('monitor_evaluation');
    expect(evalLog.diagnostics.hostReachable).toBe(true);
    expect(evalLog.diagnostics.heartbeat.timedOut).toBe(false);
    expect(evalLog.changes[0].cause).toBe('service_not_active');
    expect(evalLog.discordNotification.willSend).toBe(true);
    expect(evalLog.discordNotification.reasons[0]).toBe("Valheim service is 'failed' (host reachable)");
  });

  it('logs hostReachable false and heartbeat_timeout when agent heartbeat is stale', async () => {
    const now = Date.now();
    mockFetchMonitorStatuses.mockResolvedValueOnce({
      agentState: {
        ipAddress: '1.2.3.4',
        status: 'active',
        updatedTimestamp: now - 6 * 60 * 1000,
      },
      lambdaState: {
        ipAddress: '1.2.3.4',
        status: 'active',
      },
    });

    await handler();

    expect(mockSendDiscordMessage).toHaveBeenCalledWith(
      secrets,
      '**Valheim Server Status Updates**\nServer Status: 🔴 Down\n-# Agent heartbeat timed out (host offline or agent stopped reporting)'
    );

    const evalLog = JSON.parse(logSpy.mock.calls[0][0] as string);
    expect(evalLog.event).toBe('monitor_evaluation');
    expect(evalLog.diagnostics.hostReachable).toBe(false);
    expect(evalLog.diagnostics.heartbeat.timedOut).toBe(true);
    expect(evalLog.changes[0].cause).toBe('heartbeat_timeout');
    expect(evalLog.discordNotification.willSend).toBe(true);
    expect(evalLog.discordNotification.reasons[0]).toContain('Agent heartbeat timed out');
  });
});

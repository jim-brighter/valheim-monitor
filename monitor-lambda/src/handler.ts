import { fetchMonitorStatuses, saveLambdaStatus } from './db.js';
import { sendDiscordMessage } from './discord.js';
import { evaluateStatusChange } from './evaluator.js';
import { getSecrets } from './secrets.js';

/**
 * Main AWS Lambda handler entry point.
 * Orchestrates secrets fetching, status evaluation, database updates, and Discord notifications.
 *
 * @param event - AWS Lambda event object
 */
export async function handler(event?: unknown): Promise<void> {
  const secrets = await getSecrets();
  const tableName = process.env.TABLE_NAME;

  if (!tableName) {
    throw new Error('TABLE_NAME environment variable is not defined');
  }

  const now = Date.now();
  const { agentState, lambdaState } = await fetchMonitorStatuses(tableName);

  const { shouldNotify, updatedLambdaState, messageContent, changes, diagnostics } = evaluateStatusChange({
    agentState,
    lambdaState,
    secrets,
    now,
  });

  console.log(JSON.stringify({
    event: 'monitor_evaluation',
    evaluatedAt: new Date(now).toISOString(),
    agentState,
    lambdaState,
    diagnostics,
    changes,
    discordNotification: {
      willSend: shouldNotify,
      reasons: shouldNotify ? changes.map((c) => c.reason) : ['No state changes detected'],
      messageContent,
    },
  }));

  if (!shouldNotify || !updatedLambdaState || !messageContent) {
    return;
  }

  await saveLambdaStatus(tableName, updatedLambdaState);
  await sendDiscordMessage(secrets, messageContent);

  console.log(JSON.stringify({
    event: 'discord_notification_sent',
    updatedLambdaState,
  }));
}

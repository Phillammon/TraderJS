import { Client } from "kol.js";

import { config } from "./lib/config.js";
import { loadRelevantItemsAndEffects } from "./lib/gameconstants.js";
import { log } from "./lib/logger.js";
import { PollChatTask, TraderTasks } from "./lib/tasks/index.js";
import { TraderState } from "./lib/state.js";
import { startOrderWebServer } from "./lib/webserver.js";

const kolClient = new Client(config.KOL_USER, config.KOL_PASS);
const state = new TraderState(config.STATE_DB_FILE, config.STATE_FILE);
if (state.migratedLegacyState) {
  log.info("Imported legacy JSON state into SQLite", {
    legacyStateFile: config.STATE_FILE,
    stateDatabaseFile: config.STATE_DB_FILE,
  });
}
let orderWebServer: Awaited<ReturnType<typeof startOrderWebServer>> | undefined;
let shutdownRequested = false;

log.info("Starting TraderJS", {
  stateDatabaseFile: config.STATE_DB_FILE,
  loopDelaySeconds: config.LOOP_DELAY,
  chatPollDelaySeconds: config.CHAT_POLL_DELAY,
  debug: config.DEBUG,
});

const requestShutdown = (signal: NodeJS.Signals) => {
  if (!shutdownRequested) {
    shutdownRequested = true;
    log.info(`Received ${signal}; finishing current work before shutdown.`);
  }
};

const handleInterrupt = () => requestShutdown("SIGINT");
const handleTermination = () => requestShutdown("SIGTERM");

process.on("SIGINT", handleInterrupt);
process.on("SIGTERM", handleTermination);

const runTrader = async (): Promise<void> => {
  let loopIteration = 0;
  while (!shutdownRequested) {
    loopIteration++;
    log.debug("Trader loop iteration started", {
      loopIteration,
      players: state.players.size,
      processedKmails: state.processedKmailIds.size,
      pendingKmailActions: state.pendingKmailActions.size,
      pendingChatBuyOrders: state.pendingChatBuyOrders.size,
      pendingKmailReplies: state.pendingKmailReplies.size,
      pendingOperatorNotifications: state.pendingOperatorNotifications.size,
    });
    if (kolClient.isRollover()) {
      log.info("Rollover detected; waiting for it to end", { loopIteration });
      await kolClient.waitForRolloverEnd();
      if (shutdownRequested) {
        break;
      }
      await kolClient.login();
      log.info("Logged in again after rollover", { loopIteration });
    }
    try {
      log.debug("Refreshing session and inventory data", { loopIteration });
      await kolClient.checkLoggedIn();
      await kolClient.inventory.get.refresh();
      log.debug("Data refresh succeeded", {
        loopIteration,
        hp: kolClient.hp,
        adventures: kolClient.adventures,
        fullness: kolClient.fullness,
        inebriety: kolClient.inebriety,
      });
    } catch (e) {
      log.error("Session and inventory refresh failed", e);
      log.warn("Skipping task processing after a failed data refresh", {
        loopIteration,
        retryDelaySeconds: config.LOOP_DELAY,
      });
      if (shutdownRequested) {
        break;
      }
      log.debug(`Data refresh failed; waiting ${config.LOOP_DELAY} seconds`, {
        loopIteration,
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 1000 * config.LOOP_DELAY);
      });
      continue;
    }

    let attemptedTask = false;
    let taskFailed = false;
    try {
      for (const task of TraderTasks) {
        if (shutdownRequested) {
          break;
        }

        let taskIsDone = true;
        const statusStarted = Date.now();
        try {
          taskIsDone = await task.done(kolClient, state);
          log.debug(`Status check for task ${task.name}`, {
            done: taskIsDone,
            elapsedMs: Date.now() - statusStarted,
            loopIteration,
          });
        } catch (e) {
          log.warn(
            `Status check for task ${task.name} failed; checking later tasks`,
            {
              loopIteration,
            },
          );
          log.error(`Status check for task ${task.name} failed`, e);
          taskFailed = true;
          continue;
        }

        if (shutdownRequested || taskIsDone) {
          continue;
        }

        const logTaskExecution = task !== PollChatTask;
        if (logTaskExecution) {
          log.info(`Executing task: ${task.name}`, { loopIteration });
        }
        attemptedTask = true;
        const executeStarted = Date.now();
        try {
          const result = await task.execute(kolClient, state);
          if (!result) {
            log.warn(`Execution of task ${task.name} returned false`, {
              loopIteration,
              elapsedMs: Date.now() - executeStarted,
            });
            taskFailed = true;
          } else {
            log.debug(`Execution of task ${task.name} completed`, {
              loopIteration,
              elapsedMs: Date.now() - executeStarted,
            });
            if (logTaskExecution) {
              log.info(`Successfully executed task ${task.name}`, {
                loopIteration,
                elapsedMs: Date.now() - executeStarted,
              });
            }
          }
        } catch (e) {
          log.warn(
            `Execution of task ${task.name} failed; stopping this task cycle`,
            {
              loopIteration,
              elapsedMs: Date.now() - executeStarted,
            },
          );
          log.error(`Execution of task ${task.name} threw an exception`, e);
          taskFailed = true;
        }
        break;
      }
    } finally {
      try {
        await orderWebServer?.refresh();
      } catch (e) {
        log.error("Refreshing the web order snapshot failed", e);
      }
    }

    if (shutdownRequested) {
      break;
    }

    if (!attemptedTask || taskFailed) {
      log.debug(
        `No task attempted or a task failed; waiting ${Math.min(config.LOOP_DELAY, config.CHAT_POLL_DELAY)} seconds`,
        { loopIteration, attemptedTask, taskFailed },
      );
      await new Promise((resolve) => {
        setTimeout(
          resolve,
          1000 * Math.min(config.LOOP_DELAY, config.CHAT_POLL_DELAY),
        );
      });
    }
  }
};

try {
  await kolClient.login();
  await kolClient.loadGameData();
  await loadRelevantItemsAndEffects();
  orderWebServer = await startOrderWebServer(state);
  log.info(
    `Live order webserver listening on http://localhost:${orderWebServer.port}`,
  );
  if (!shutdownRequested) {
    await runTrader();
  }
} finally {
  try {
    await orderWebServer?.close();
  } catch (e) {
    log.error("Closing the web order server failed", e);
  }
  kolClient.dispose();
  state.close();
  process.off("SIGINT", handleInterrupt);
  process.off("SIGTERM", handleTermination);
  log.info("TraderJS shut down cleanly.");
}

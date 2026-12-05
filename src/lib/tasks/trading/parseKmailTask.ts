import { config } from "../../config.js";
import { log } from "../../logger.js";
import type { Task } from "../../types.js";
import {
  finishKmailProcessing,
  getKmailAction,
  hasUnopenedGiftPackages,
  processIncomingKmail,
} from "./buyOrderWorkflow.js";

export const ParseKmailTask: Task = {
  name: "Parse Kmail",
  done: async (client, state) => {
    if (await hasUnopenedGiftPackages(client)) {
      log.debug("Kmail processing deferred because unopened gift packages are present");
      return true;
    }

    const messages = await client.kmail.fetch(100);
    const pendingMessages = messages.filter(
      (message) =>
        !state.processedKmailIds.has(message.id) &&
        !state.pendingKmailActions.has(message.id),
    );
    log.debug("Kmail processing status", {
      inboxMessages: messages.length,
      pendingMessages: pendingMessages.length,
      processedKmailIds: state.processedKmailIds.size,
      pendingKmailActions: state.pendingKmailActions.size,
    });
    return pendingMessages.length === 0;
  },
  execute: async (client, state) => {
    if (await hasUnopenedGiftPackages(client)) {
      log.debug("Kmail processing skipped because unopened gift packages are present");
      return true;
    }

    const messages = await client.kmail.fetch(100);
    const pendingMessages = messages.filter(
      (message) => !state.processedKmailIds.has(message.id),
    );
    const processingOrder = [
      ...pendingMessages.filter(
        (message) => message.who.id !== config.OPERATOR_ID,
      ),
      ...pendingMessages.filter(
        (message) => message.who.id === config.OPERATOR_ID,
      ),
    ];
    log.debug("Preparing pending kmails for processing", {
      inboxMessages: messages.length,
      pendingMessages: pendingMessages.length,
      operatorMessages: pendingMessages.filter(
        (message) => message.who.id === config.OPERATOR_ID,
      ).length,
    });
    for (const message of processingOrder) {
      state.setPlayerName(message.who.id, message.who.name);
      const action = getKmailAction(message);
      log.debug("Classified incoming kmail", {
        messageId: message.id,
        senderId: message.who.id,
        senderName: message.who.name,
        meat: message.meat,
        itemCount: message.items.size,
        action: action ?? "process immediately",
      });
      if (action) {
        state.queueKmailAction(message.id, action);
        state.save();
        continue;
      }

      const result = await processIncomingKmail(client, message, state);
      finishKmailProcessing(message, result, state);
    }

    return true;
  },
};

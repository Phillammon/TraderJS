import { createHash } from "node:crypto";
import { config } from "../../config.js";
import { log } from "../../logger.js";
import { parseChatCommand } from "./chatCommands.js";
import { queueUnrecognizedChatMessage } from "./operator.js";
import { sendKmailMessage } from "./kmailUtils.js";
import {
  emergencyCancelAllOrdersAndReturnAllGoods,
  emergencyTradingHalt,
} from "../account/emergencyTrading.js";
import type { Task } from "../../types.js";

export const PollChatTask: Task = {
  name: "Poll Chat",
  done: async (_client, state) =>
    Date.now() - state.lastChatPoll < config.LOOP_DELAY * 1000,
  execute: async (client, state) => {
    const messages = await client.chat.fetch();
    let privateMessageCount = 0;
    let queuedCommandCount = 0;
    let queuedBuyOrderCount = 0;
    let rejectedMessageCount = 0;
    log.debug("Fetched chat messages", { messageCount: messages.length });
    for (const message of messages) {
      if (message.type !== "private") {
        continue;
      }
      privateMessageCount++;
      state.setPlayerName(message.who.id, message.who.name);
      if (message.msg.includes("@")) {
        const timestamp = Number.isNaN(message.time.getTime())
          ? "invalid timestamp"
          : message.time.toISOString();
        const id = createHash("sha256")
          .update(JSON.stringify([message.who.id, timestamp, message.msg]))
          .digest("hex");
        state.enqueueChatBuyOrder({
          id,
          playerId: message.who.id,
          playerName: message.who.name,
          message: message.msg,
          timestamp,
        });
        queuedBuyOrderCount++;
        log.debug("Queued chat buy-order request", {
          playerId: message.who.id,
          playerName: message.who.name,
          timestamp,
        });
        continue;
      }
      const trimmedMessage = message.msg.trim();
      if (
        message.who.id === config.OPERATOR_ID &&
        /^(emergencyhalt|emergencyreturn|resumetrading)$/i.test(trimmedMessage)
      ) {
        if (/^emergencyhalt$/i.test(trimmedMessage)) {
          emergencyTradingHalt(state);
          log.error("Operator enabled the emergency trading halt");
          await client.chat.send(
            message.who.id,
            "Emergency trading halt enabled. New orders and fulfillment are paused; active orders remain until cancelled.",
          );
        } else if (/^emergencyreturn$/i.test(trimmedMessage)) {
          const result = await emergencyCancelAllOrdersAndReturnAllGoods(
            client,
            state,
          );
          log.error("Operator ran emergency cancel-all and asset return", {
            cancelledOrders: result.cancelledOrders,
            returnedPlayers: result.returnedPlayers,
            returnedMeat: result.returnedMeat,
            returnedItems: result.returnedItems,
            issues: result.issues,
          });
          await client.chat.send(
            message.who.id,
            [
              `Emergency return complete: cancelled ${result.cancelledOrders} order(s), returned ${result.returnedMeat.toLocaleString()} meat and ${result.returnedItems.toLocaleString()} item(s) to ${result.returnedPlayers} player(s).`,
              result.issues.length
                ? `Some assets remain stored: ${result.issues.slice(0, 5).join("; ")}${result.issues.length > 5 ? `; and ${result.issues.length - 5} more` : ""}.`
                : "All transferable player assets were returned.",
              "Trading remains halted. Bot promotional assets remain in the bot account.",
            ].join(" "),
          );
        } else {
          state.tradingHalted = false;
          log.warn("Operator resumed trading");
          await client.chat.send(
            message.who.id,
            "Trading resumed. Orders cancelled by an emergency return were not restored.",
          );
        }
        continue;
      }
      if (
        message.who.id === config.OPERATOR_ID &&
        /^forcewithdraw(?:\s|$)/i.test(trimmedMessage)
      ) {
        const match = /^forcewithdraw\s+(\d+)$/i.exec(trimmedMessage);
        const playerId = match ? Number(match[1]) : Number.NaN;
        if (!Number.isSafeInteger(playerId) || playerId <= 0) {
          log.info("Sending private chat response", {
            recipientId: message.who.id,
            recipientName: message.who.name,
          });
          await client.chat.send(
            message.who.id,
            "Usage: forcewithdraw <positive player ID>.",
          );
          continue;
        }
        state.enqueueChatRequest("forcewithdraw", playerId);
        queuedCommandCount++;
        log.debug("Queued force-withdraw chat command", {
          playerId: message.who.id,
          targetPlayerId: playerId,
        });
        log.info("Sending private chat response", {
          recipientId: message.who.id,
          recipientName: message.who.name,
        });
        await client.chat.send(
          message.who.id,
          `Queued force withdrawal for player ${playerId}.`,
        );
        continue;
      }
      const cancelMatch = /^cancel\s+(.+)$/i.exec(message.msg.trim());
      if (cancelMatch) {
        state.enqueueCancelRequest(
          message.who.id,
          cancelMatch[1]!,
          message.who.name,
        );
        queuedCommandCount++;
        log.debug("Queued cancel-order chat command", {
          playerId: message.who.id,
          itemSelector: cancelMatch[1],
        });
        continue;
      }
      if (/^cancel$/i.test(message.msg.trim())) {
        rejectedMessageCount++;
        log.debug("Rejected incomplete cancel-order chat command", {
          playerId: message.who.id,
        });
        state.queueOperatorNotification(
          `chat-cancel:${message.who.id}:${Date.now()}`,
          `Player ${message.who.id} sent an invalid cancel command without an item selector. Quoted message: "${message.msg}"`,
        );
        await sendKmailMessage(
          client,
          message.who.id,
          'Please include an item name or ID, for example: "cancel seal-clubbing club".',
          undefined,
          message.who.name,
        );
        continue;
      }
      const command = parseChatCommand(message.msg);
      if (command) {
        state.enqueueChatRequest(command, message.who.id);
        queuedCommandCount++;
        log.debug("Queued chat command", {
          playerId: message.who.id,
          command,
        });
      } else {
        rejectedMessageCount++;
        log.debug(
          "Queued unrecognized private chat message for operator review",
          {
            playerId: message.who.id,
          },
        );
        queueUnrecognizedChatMessage(state, message);
        log.info("Sending private chat response", {
          recipientId: message.who.id,
          recipientName: message.who.name,
        });
        await client.chat.send(
          message.who.id,
          'I don\'t recognize that command. Message ne "help" to see what I can do.',
        );
      }
    }
    state.lastChatPoll = Date.now();
    log.debug("Chat polling completed", {
      messageCount: messages.length,
      privateMessageCount,
      queuedCommandCount,
      queuedBuyOrderCount,
      rejectedMessageCount,
    });
    return true;
  },
};

import { gameData } from "kol.js";
import { config } from "../../config.js";
import { PROMOTIONAL_ACCOUNT_ID, type TraderState } from "../../state.js";
import { sendKmailMessage } from "../communication/kmailUtils.js";
import { getCommandAccountId } from "../account/commandAccount.js";
import { findItemByName, formatItemName } from "../shared/itemUtils.js";
import { log } from "../../logger.js";
import type { Task } from "../../types.js";

type CancelResult = {
  message: string;
  rejectionReason?: string;
};

export async function cancelOrderForPlayer(
  state: TraderState,
  playerId: number,
  selector: string,
): Promise<CancelResult> {
  const itemName = selector.trim();
  let item = await findItemByName(itemName);
  if (!item && /^\d+$/.test(itemName)) {
    const itemId = Number(itemName);
    if (Number.isSafeInteger(itemId) && itemId > 0) {
      item = await gameData.findItemById(itemId);
    }
  }
  if (!item) {
    const reason = `Could not find an item named or numbered "${itemName}".`;
    return {
      message: `I couldn't cancel an order: ${reason}`,
      rejectionReason: reason,
    };
  }

  const releasedMeat = state.cancelBuyOrder(playerId, item.id);
  const displayName = formatItemName(item.name);
  const accountDescription =
    playerId === PROMOTIONAL_ACCOUNT_ID ? "The bot doesn't" : "You don't";
  if (releasedMeat === 0) {
    return {
      message: `${accountDescription} have an active buy order for ${displayName} (item ${item.id}).`,
    };
  }
  log.info(
    `[Trader] Cancelled ${playerId === PROMOTIONAL_ACCOUNT_ID ? "bot-funded" : state.getPlayerLabel(playerId)} buy order for ${displayName} (item ${item.id}); ${releasedMeat.toLocaleString()} reserved meat released.`,
  );
  return {
    message:
      playerId === PROMOTIONAL_ACCOUNT_ID
        ? `Cancelled the bot-funded buy order for ${displayName} (item ${item.id}) and released ${releasedMeat.toLocaleString()} bot-owned meat.`
        : `Cancelled your buy order for ${displayName} (item ${item.id}) and moved ${releasedMeat.toLocaleString()} reserved meat to your surplus.`,
  };
}

export const CancelOrderTask: Task = {
  name: "Cancel Order",
  done: async (_client, state) => state.cancelQueue.length === 0,
  execute: async (client, state) => {
    const request = state.cancelQueue[0];
    if (!request) {
      return true;
    }

    if (request.playerName) {
      state.setPlayerName(request.playerId, request.playerName);
    }
    const accountId = getCommandAccountId(request.playerId);
    const orderIdMatch = /^(\d+):(\d+)$/.exec(request.item.trim());
    let result: CancelResult;
    if (request.playerId === config.OPERATOR_ID && orderIdMatch) {
      const targetPlayerId = Number(orderIdMatch[1]);
      const itemId = Number(orderIdMatch[2]);
      const targetPlayer = state.players.get(targetPlayerId);
      const order = targetPlayer?.orders.get(itemId);
      if (
        !Number.isSafeInteger(targetPlayerId) ||
        !Number.isSafeInteger(itemId) ||
        targetPlayerId < 0 ||
        itemId <= 0 ||
        !order ||
        order.meat <= 0 ||
        order.price <= 0
      ) {
        result = {
          message: `Could not find an active order with ID ${request.item.trim()}.`,
          rejectionReason: `No active order found for ID ${request.item.trim()}.`,
        };
      } else {
        const releasedMeat = state.cancelBuyOrder(targetPlayerId, itemId);
        const ownerName =
          targetPlayerId === PROMOTIONAL_ACCOUNT_ID
            ? "the bot promotional account"
            : (targetPlayer?.name ?? `player ${targetPlayerId}`);
        result = {
          message: `Cancelled order ${targetPlayerId}:${itemId} for ${ownerName} and released ${releasedMeat.toLocaleString()} meat.`,
        };
        log.info(
          `[Trader] Operator cancelled order ${targetPlayerId}:${itemId} for ${ownerName}; ${releasedMeat.toLocaleString()} reserved meat released.`,
        );
      }
    } else {
      result = await cancelOrderForPlayer(state, accountId, request.item);
    }
    await sendKmailMessage(
      client,
      request.playerId,
      result.message,
      undefined,
      request.playerName,
    );
    if (result.rejectionReason) {
      state.queueOperatorNotification(
        `chat-cancel:${request.playerId}:${Date.now()}`,
        `${state.getPlayerLabel(request.playerId)} sent an invalid cancel command: ${result.rejectionReason} Selector: "${request.item}"`,
      );
    }
    state.completeCancelRequest(request);
    return true;
  },
};

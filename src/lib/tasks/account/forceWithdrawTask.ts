import { getWithdrawableAssets } from "../../orders.js";
import { config } from "../../config.js";
import type { Task } from "../../types.js";
import { sendKmailMessage } from "../communication/kmailUtils.js";
import { sendWithdrawal } from "./withdrawalSupport.js";

export const ForceWithdrawTask: Task = {
  name: "Force Withdraw",
  done: async (_client, state) => state.forceWithdrawQueue.length === 0,
  execute: async (client, state) => {
    const playerId = state.forceWithdrawQueue[0];
    if (playerId === undefined) {
      return true;
    }

    const stored = state.getPlayer(playerId);
    const available = getWithdrawableAssets(stored);
    if (available.items.size === 0 && available.meat === 0) {
      state.completeChatRequest("forcewithdraw", playerId);
      state.save();
      await sendKmailMessage(
        client,
        config.OPERATOR_ID,
        `Force withdrawal for player ${playerId} skipped: no withdrawable assets are available.`,
        undefined,
        state.getPlayer(config.OPERATOR_ID).name,
      );
      return true;
    }

    await sendWithdrawal(client, playerId, available, stored, state);
    state.completeChatRequest("forcewithdraw", playerId);
    state.save();
    const itemTypeCount = available.items.size;
    await sendKmailMessage(
      client,
      config.OPERATOR_ID,
      `Force withdrawal completed for player ${playerId}: ${available.meat.toLocaleString()} meat and ${itemTypeCount} item type(s) sent.`,
      undefined,
      state.getPlayer(config.OPERATOR_ID).name,
    );
    return true;
  },
};

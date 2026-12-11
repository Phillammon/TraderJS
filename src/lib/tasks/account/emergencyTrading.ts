import type { Client } from "kol.js";
import { getWithdrawableAssets } from "../../orders.js";
import { PROMOTIONAL_ACCOUNT_ID, type TraderState } from "../../state.js";
import { sendWithdrawal } from "./withdrawalSupport.js";

export function emergencyTradingHalt(state: TraderState): void {
  state.tradingHalted = true;
}

export async function emergencyCancelAllOrdersAndReturnAllGoods(
  client: Client,
  state: TraderState,
): Promise<{
  cancelledOrders: number;
  returnedPlayers: number;
  returnedMeat: number;
  returnedItems: number;
  issues: string[];
}> {
  emergencyTradingHalt(state);
  const cancelledOrders = state.cancelAllBuyOrders();
  let returnedPlayers = 0;
  let returnedMeat = 0;
  let returnedItems = 0;
  const issues: string[] = [];

  for (const [playerId, stored] of [...state.players]) {
    if (playerId === PROMOTIONAL_ACCOUNT_ID) {
      continue;
    }

    const available = getWithdrawableAssets(stored);
    if (available.items.size === 0 && available.meat === 0) {
      continue;
    }

    try {
      const recipient = await client.players.fetch(playerId, { cache: false });
      if (!recipient) {
        issues.push(`Player ${playerId}: account could not be verified`);
        continue;
      }
      state.setPlayerName(playerId, recipient.name);
      if (recipient.inHardcore || recipient.inRonin) {
        issues.push(
          `Player ${playerId}: cannot receive assets in Hardcore or Ronin`,
        );
        continue;
      }
      if (recipient.path === "Legacy of Loathing") {
        available.items.clear();
        if (stored.items.size > 0) {
          issues.push(
            `Player ${playerId}: items cannot be sent in Legacy of Loathing`,
          );
        }
      }
      if (available.items.size === 0 && available.meat === 0) {
        continue;
      }

      const meatToReturn = available.meat;
      const itemsToReturn = [...available.items.values()].reduce(
        (total, quantity) => total + quantity,
        0,
      );
      await sendWithdrawal(client, playerId, available, stored, state);
      returnedPlayers++;
      returnedMeat += meatToReturn;
      returnedItems += itemsToReturn;
    } catch (error) {
      issues.push(
        `Player ${playerId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    cancelledOrders,
    returnedPlayers,
    returnedMeat,
    returnedItems,
    issues,
  };
}

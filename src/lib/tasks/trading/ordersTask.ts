import { getItemName } from "../shared/itemUtils.js";
import { sendKmailMessage } from "../communication/kmailUtils.js";
import { aggregateBuyOrders, getOrderQuantity } from "../../orders.js";
import { config } from "../../config.js";
import { getCommandAccountId } from "../account/commandAccount.js";
import type { Task } from "../../types.js";

export const OrdersTask: Task = {
  name: "Orders",
  done: async (_client, state) => state.ordersQueue.length === 0,
  execute: async (client, state) => {
    const playerId = state.peekChatRequest("orders");
    if (playerId === undefined) {
      return true;
    }

    if (playerId === config.OPERATOR_ID) {
      const orderLines = (
        await Promise.all(
          [...state.players.entries()].flatMap(([ownerId, player]) =>
            [...player.orders.entries()]
              .filter(([, order]) => order.meat > 0 && order.price > 0)
              .map(async ([itemId, order]) => {
                const itemName = await getItemName(itemId);
                const quantity = getOrderQuantity(order.meat, order.price);
                const ownerName =
                  ownerId === 0
                    ? "Bot promotional account"
                    : (player.name ?? `Player ${ownerId}`);
                return `Order ${ownerId}:${itemId} | ${ownerName} | ${itemName} (item ${itemId}) | ${quantity.toLocaleString()} at ${order.price.toLocaleString()} meat each (${order.meat.toLocaleString()} meat reserved)`;
              }),
          ),
        )
      ).toSorted((lineA, lineB) => lineA.localeCompare(lineB));
      await sendKmailMessage(
        client,
        playerId,
        [
          "All active buy orders (cancel with: cancel <playerId>:<itemId>):",
          orderLines.length ? orderLines.join("\n") : "- None",
        ].join("\n"),
        undefined,
        state.getPlayer(playerId).name,
      );
      state.completeChatRequest("orders", playerId);
      return true;
    }

    const accountId = getCommandAccountId(playerId);
    const ownOrders = state.getPlayer(accountId).orders;
    const ownLines = (
      await Promise.all(
        [...ownOrders.entries()]
          .filter(([, order]) => order.meat > 0 && order.price > 0)
          .map(async ([itemId, order]) => {
            const itemName = await getItemName(itemId);
            const quantity = getOrderQuantity(order.meat, order.price);
            return [
              `${itemName} (ID ${itemId})`,
              `-- ${quantity.toLocaleString()} at ${order.price.toLocaleString()} meat each (${order.meat.toLocaleString()} meat reserved)`,
            ].join("\n");
          }),
      )
    ).toSorted((lineA, lineB) =>
      lineA.localeCompare(lineB, undefined, { sensitivity: "accent" }),
    );
    const aggregatedOrders = aggregateBuyOrders(state.players, accountId);
    const marketLines = (
      await Promise.all(
        [...aggregatedOrders.entries()].map(async ([itemId, priceLevels]) => {
          const itemName = await getItemName(itemId);
          const levels = [...priceLevels.entries()].sort(
            ([priceA], [priceB]) => priceB - priceA,
          );
          const highestLevels = levels.slice(0, 3).map(([price, quantity]) => {
            return `-- ${quantity.toLocaleString()} at ${price.toLocaleString()} meat each`;
          });
          const lowerQuantity = levels
            .slice(3)
            .reduce((total, [, quantity]) => total + quantity, 0);
          if (lowerQuantity > 0) {
            highestLevels.push(
              `-- And ${lowerQuantity.toLocaleString()} more at lower prices`,
            );
          }
          return `${itemName} (ID ${itemId})\n${highestLevels.join("\n")}`;
        }),
      )
    ).toSorted((lineA, lineB) =>
      lineA.localeCompare(lineB, undefined, { sensitivity: "accent" }),
    );
    await sendKmailMessage(
      client,
      playerId,
      [
        accountId === playerId
          ? "Your active buy orders:"
          : "The bot's promotional buy orders:",
        ownLines.length ? ownLines.join("\n") : "- None",
        "",
        "Other buy orders:",
        marketLines.length ? marketLines.join("\n") : "- None",
      ].join("\n"),
      undefined,
      state.getPlayer(playerId).name,
    );
    state.completeChatRequest("orders", playerId);
    return true;
  },
};

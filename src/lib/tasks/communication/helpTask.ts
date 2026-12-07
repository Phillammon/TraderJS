import type { Task } from "../../types.js";
import { sendKmailMessage } from "./kmailUtils.js";
import { config } from "../../config.js";

export const HelpTask: Task = {
  name: "Help",
  done: async (_client, state) => state.helpQueue.length === 0,
  execute: async (client, state) => {
    const playerId = state.peekChatRequest("help");
    if (playerId === undefined) {
      return true;
    }

    if (playerId === config.OPERATOR_ID) {
      await sendKmailMessage(
        client,
        playerId,
        [
          "Operator commands:",
          "- orders: list every active order with its order ID",
          "- cancel <playerId>:<itemId>: cancel an order by ID",
          "- balance: show the bot's promotional balance and orders",
          "- withdraw: unallocate promotional assets without sending them to a player",
          "- forcewithdraw <playerId>: return a player's available stored assets",
          "- emergencyhalt: pause new orders and fulfillment; active orders remain",
          "- emergencyreturn: halt trading, cancel all orders, and return available player assets",
          "- resumetrading: resume order creation and fulfillment; cancelled orders are not restored",
        ].join("\n"),
        undefined,
        state.getPlayer(playerId).name,
      );
      state.completeChatRequest("help", playerId);
      return true;
    }

    await sendKmailMessage(
      client,
      playerId,
      [
        "Hi! I'm TheTrader, your friendly neighbourhood buy order bot.",
        "",
        "Message one of these commands to me:",
        "- help: show these instructions",
        "- orders: list active buy orders",
        "- balance: show your active buy orders and what I'm holding for you",
        "- withdraw: return your available stored meat and items",
        "- cancel [item name or item id]: cancel your buy order for an item",
        ...(playerId === config.OPERATOR_ID
          ? [
              "- cancel [playerId:itemId]: cancel any listed order by order ID",
              "- emergencyhalt: pause new orders and order fulfillment",
              "- emergencyreturn: halt trading, cancel all orders, and return stored player assets",
              "- resumetrading: resume order creation and fulfillment",
            ]
          : []),
        "",
        "To create a buy order, send me a one-line note, with or without attached meat:",
        "[optional quantity] x [item name or item id] @ [price per item]",
        "For example: 3 x seal-clubbing club @ 100",
        "The quantity is optional; if omitted, I use as much available meat as possible.",
        "Available meat includes existing surplus and any attached meat. Any remainder goes to surplus.",
        "Surplus meat stays in your account until you request a withdrawal.",
        "Prices must be between 100 and 1,000,000,000 meat per item.",
        "A new order replaces your existing order for that item.",
        "",
        "To fulfil a buy order, send me the items you want to sell.",
      ].join("\n"),
      undefined,
      state.getPlayer(playerId).name,
    );
    state.completeChatRequest("help", playerId);
    return true;
  },
};

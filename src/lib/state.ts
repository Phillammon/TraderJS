import * as fs from "node:fs";
import * as path from "node:path";
import Database from "better-sqlite3";

export const MIN_BUY_ORDER_PRICE = 100;
export const MAX_BUY_ORDER_PRICE = 1_000_000_000;
export const PROMOTIONAL_ACCOUNT_ID = 0;

export type BuyOrder = {
  meat: number;
  price: number;
  lastModified: string;
};

export type PlayerState = {
  name?: string;
  orders: Map<number, BuyOrder>;
  meat: number;
  items: Map<number, number>;
  surplusMeat: number;
  surplusItems: Map<number, number>;
  transactions: TradeTransaction[];
};

export type TradeTransaction =
  | {
      type: "bought";
      itemId: number;
      timestamp: string;
      price: number;
      quantity: number;
      remainingQuantity: number;
    }
  | {
      type: "sold";
      itemId: number;
      timestamp: string;
      price: number;
      quantity: number;
      meat: number;
      remainingMeat: number;
    };

export type AuditTransaction =
  | {
      type: "trade";
      sellerId: number;
      buyerId: number;
      itemId: number;
      timestamp: string;
      price: number;
      quantity: number;
    }
  | {
      type: "bought";
      playerId: number;
      itemId: number;
      timestamp: string;
      price: number;
      quantity: number;
    }
  | {
      type: "sold";
      playerId: number;
      itemId: number;
      timestamp: string;
      price: number;
      quantity: number;
      meat: number;
    }
  | {
      type: "withdrawn";
      playerId: number;
      timestamp: string;
      meat: number;
      items: Record<string, number>;
    }
  | {
      type: "sent";
      playerId: number;
      timestamp: string;
      meat: number;
      items: Record<string, number>;
    }
  | {
      type: "surplus";
      playerId: number;
      timestamp: string;
      meat: number;
      items: Record<string, number>;
    }
  | {
      type: "orderCancelled";
      playerId: number;
      itemId: number;
      timestamp: string;
      meat: number;
    }
  | {
      type: "unallocated";
      playerId: number;
      timestamp: string;
      meat: number;
      items: Record<string, number>;
    };

type StoredPlayerState = {
  name?: string;
  orders: Record<string, BuyOrder>;
  meat: number;
  items: Record<string, number>;
  transactions: TradeTransaction[];
  surplusMeat?: number;
  surplusItems?: Record<string, number>;
};

type PendingKmailReply = {
  playerId: number;
  message: string;
  items?: Record<string, number>;
};

export type KmailAction = "create" | "fulfill";
export type ChatBuyOrderRequest = {
  id: string;
  playerId: number;
  playerName: string;
  message: string;
  timestamp: string;
};

type StoredState = {
  players: Record<string, StoredPlayerState>;
  tradingHalted?: boolean;
  lastBeacon?: number;
  lastChatPoll?: number;
  lastWithdrawalInterval?: number;
  lastLedgerLogInterval?: number;
  pendingAuditTransactions?: AuditTransaction[];
  processedKmailIds?: number[];
  pendingKmailActions?: Record<string, KmailAction>;
  pendingChatBuyOrders?: Record<string, ChatBuyOrderRequest>;
  seenChatBuyOrderIds?: string[];
  pendingChatReplies?: Record<string, { playerId: number; message: string }>;
  pendingKmailReplies?: Record<string, PendingKmailReply>;
  pendingOperatorNotifications?: Record<string, string>;
  cancelQueue?: { playerId: number; playerName?: string; item: string }[];
  chatQueues?: Partial<Record<ChatCommand, number[]>>;
};

const tracked = <T>(value: T, changed: () => void): T => {
  const proxies = new WeakMap<object, object>();
  const wrap = <V>(current: V): V => {
    if (current === null || typeof current !== "object") {
      return current;
    }
    const existing = proxies.get(current);
    if (existing) {
      return existing as V;
    }
    if (current instanceof Map) {
      let proxy: Map<unknown, unknown>;
      proxy = new Proxy(current, {
        get(target, property) {
          if (property === "set") {
            return (key: unknown, next: unknown) => {
              target.set(key, next);
              changed();
              return proxy;
            };
          }
          if (property === "delete") {
            return (key: unknown) => {
              const deleted = target.delete(key);
              if (deleted) changed();
              return deleted;
            };
          }
          if (property === "clear") {
            return () => {
              if (target.size > 0) {
                target.clear();
                changed();
              }
            };
          }
          if (property === "get") {
            return (key: unknown) => wrap(target.get(key));
          }
          if (property === "values") {
            return function* () {
              for (const entry of target.values()) yield wrap(entry);
            };
          }
          if (property === "entries" || property === Symbol.iterator) {
            return function* () {
              for (const [key, entry] of target.entries()) {
                yield [key, wrap(entry)] as const;
              }
            };
          }
          if (property === "forEach") {
            return (
              callback: (
                item: unknown,
                key: unknown,
                map: Map<unknown, unknown>,
              ) => void,
              thisArg?: unknown,
            ) =>
              target.forEach((entry, key) =>
                callback.call(thisArg, wrap(entry), key, proxy),
              );
          }
          const member = Reflect.get(target, property, target);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });
      proxies.set(current, proxy);
      return proxy as V;
    }
    if (current instanceof Set) {
      let proxy: Set<unknown>;
      proxy = new Proxy(current, {
        get(target, property) {
          if (property === "add") {
            return (next: unknown) => {
              const size = target.size;
              target.add(next);
              if (target.size !== size) changed();
              return proxy;
            };
          }
          if (property === "delete") {
            return (entry: unknown) => {
              const deleted = target.delete(entry);
              if (deleted) changed();
              return deleted;
            };
          }
          if (property === "clear") {
            return () => {
              if (target.size > 0) {
                target.clear();
                changed();
              }
            };
          }
          if (property === "values" || property === "keys") {
            return target[property].bind(target);
          }
          if (property === Symbol.iterator) {
            return target[Symbol.iterator].bind(target);
          }
          if (property === "entries") return target.entries.bind(target);
          if (property === "forEach") return target.forEach.bind(target);
          const member = Reflect.get(target, property, target);
          return typeof member === "function" ? member.bind(target) : member;
        },
      });
      proxies.set(current, proxy);
      return proxy as V;
    }
    if (Array.isArray(current)) {
      const mutators = new Set([
        "copyWithin",
        "fill",
        "pop",
        "push",
        "reverse",
        "shift",
        "sort",
        "splice",
        "unshift",
      ]);
      let proxy: unknown[];
      proxy = new Proxy(current, {
        get(target, property, receiver) {
          if (typeof property === "string" && mutators.has(property)) {
            return (...args: unknown[]) => {
              const result = Reflect.apply(
                Array.prototype[property as keyof unknown[]] as (
                  ...values: unknown[]
                ) => unknown,
                target,
                args,
              );
              changed();
              return result;
            };
          }
          return wrap(Reflect.get(target, property, receiver));
        },
        set(target, property, next) {
          const previous = Reflect.get(target, property);
          const result = Reflect.set(target, property, next);
          if (result && previous !== next) changed();
          return result;
        },
        deleteProperty(target, property) {
          const deleted = Reflect.deleteProperty(target, property);
          if (deleted) changed();
          return deleted;
        },
      });
      proxies.set(current, proxy);
      return proxy as V;
    }
    const proxy = new Proxy(current, {
      get(target, property, receiver) {
        return wrap(Reflect.get(target, property, receiver));
      },
      set(target, property, next, receiver) {
        const previous = Reflect.get(target, property, receiver);
        const result = Reflect.set(target, property, next, receiver);
        if (result && previous !== next) changed();
        return result;
      },
      deleteProperty(target, property) {
        const deleted = Reflect.deleteProperty(target, property);
        if (deleted) changed();
        return deleted;
      },
    });
    proxies.set(current, proxy);
    return proxy as V;
  };
  return wrap(value);
};

type PersistGroup =
  | "players"
  | "audit"
  | "processedKmails"
  | "kmailActions"
  | "chatBuyOrders"
  | "seenChatBuyOrders"
  | "kmailReplies"
  | "operatorNotifications"
  | "cancelQueue"
  | "chatQueues"
  | "values";

export type ChatCommand =
  | "help"
  | "orders"
  | "withdraw"
  | "balance"
  | "forcewithdraw";
export type CancelRequest = {
  playerId: number;
  playerName?: string;
  item: string;
};

export class TraderState {
  public players = new Map<number, PlayerState>();
  public tradingHalted = false;
  public lastBeacon: number;
  public lastChatPoll = 0;
  public lastWithdrawalInterval = -1;
  public lastLedgerLogInterval = -1;
  public migratedLegacyState = false;
  public pendingAuditTransactions: AuditTransaction[] = [];
  public readonly processedKmailIds = new Set<number>();
  public readonly pendingKmailActions = new Map<number, KmailAction>();
  public readonly pendingChatBuyOrders = new Map<string, ChatBuyOrderRequest>();
  public readonly seenChatBuyOrderIds = new Set<string>();
  public readonly pendingKmailReplies = new Map<string, PendingKmailReply>();
  public readonly pendingOperatorNotifications = new Map<string, string>();
  public readonly cancelQueue: CancelRequest[] = [];
  public readonly helpQueue: number[] = [];
  public readonly ordersQueue: number[] = [];
  public readonly withdrawQueue: number[] = [];
  public readonly balanceQueue: number[] = [];
  public readonly forceWithdrawQueue: number[] = [];
  private readonly stateFile: string;
  private readonly legacyStateFile: string | undefined;
  private readonly database: Database.Database;
  private hydrating = false;

  constructor(databaseFile: string, legacyStateFile?: string) {
    this.stateFile = databaseFile;
    this.legacyStateFile = legacyStateFile;
    if (databaseFile !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(databaseFile)), {
        recursive: true,
      });
    }
    this.database = new Database(databaseFile);
    this.database.pragma("journal_mode = WAL");
    this.database.pragma("foreign_keys = ON");
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS state_values (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS players (
        player_id INTEGER PRIMARY KEY,
        name TEXT,
        meat REAL NOT NULL,
        surplus_meat INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS buy_orders (
        player_id INTEGER NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
        item_id INTEGER NOT NULL,
        meat REAL NOT NULL,
        price REAL NOT NULL,
        last_modified TEXT NOT NULL,
        PRIMARY KEY (player_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS player_items (
        player_id INTEGER NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
        item_id INTEGER NOT NULL,
        quantity REAL NOT NULL,
        surplus_quantity INTEGER NOT NULL,
        PRIMARY KEY (player_id, item_id)
      );
      CREATE TABLE IF NOT EXISTS player_transactions (
        player_id INTEGER NOT NULL REFERENCES players(player_id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        transaction_json TEXT NOT NULL,
        PRIMARY KEY (player_id, position)
      );
      CREATE TABLE IF NOT EXISTS audit_transactions (
        position INTEGER PRIMARY KEY,
        transaction_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS processed_kmails (
        kmail_id INTEGER PRIMARY KEY,
        position INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_kmail_actions (
        kmail_id INTEGER PRIMARY KEY,
        action TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_chat_buy_orders (
        request_id TEXT PRIMARY KEY,
        request TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS seen_chat_buy_order_ids (
        request_id TEXT PRIMARY KEY,
        position INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_kmail_replies (
        reply_id TEXT PRIMARY KEY,
        reply TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pending_operator_notifications (
        notification_id TEXT PRIMARY KEY,
        message TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cancel_queue (
        position INTEGER PRIMARY KEY,
        player_id INTEGER NOT NULL,
        player_name TEXT,
        item TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_queue (
        command TEXT NOT NULL,
        position INTEGER NOT NULL,
        player_id INTEGER NOT NULL,
        PRIMARY KEY (command, position)
      );
    `);
    this.players = tracked(this.players, () =>
      this.persistRelational(false, "players"),
    );
    this.pendingAuditTransactions = tracked(this.pendingAuditTransactions, () =>
      this.persistRelational(false, "audit"),
    );
    this.processedKmailIds = tracked(this.processedKmailIds, () =>
      this.persistRelational(false, "processedKmails"),
    );
    this.pendingKmailActions = tracked(this.pendingKmailActions, () =>
      this.persistRelational(false, "kmailActions"),
    );
    this.pendingChatBuyOrders = tracked(this.pendingChatBuyOrders, () =>
      this.persistRelational(false, "chatBuyOrders"),
    );
    this.seenChatBuyOrderIds = tracked(this.seenChatBuyOrderIds, () =>
      this.persistRelational(false, "seenChatBuyOrders"),
    );
    this.pendingKmailReplies = tracked(this.pendingKmailReplies, () =>
      this.persistRelational(false, "kmailReplies"),
    );
    this.pendingOperatorNotifications = tracked(
      this.pendingOperatorNotifications,
      () => this.persistRelational(false, "operatorNotifications"),
    );
    this.cancelQueue = tracked(this.cancelQueue, () =>
      this.persistRelational(false, "cancelQueue"),
    );
    this.helpQueue = tracked(this.helpQueue, () =>
      this.persistRelational(false, "chatQueues"),
    );
    this.ordersQueue = tracked(this.ordersQueue, () =>
      this.persistRelational(false, "chatQueues"),
    );
    this.withdrawQueue = tracked(this.withdrawQueue, () =>
      this.persistRelational(false, "chatQueues"),
    );
    this.balanceQueue = tracked(this.balanceQueue, () =>
      this.persistRelational(false, "chatQueues"),
    );
    this.forceWithdrawQueue = tracked(this.forceWithdrawQueue, () =>
      this.persistRelational(false, "chatQueues"),
    );
    for (const key of [
      "lastBeacon",
      "lastChatPoll",
      "lastWithdrawalInterval",
      "lastLedgerLogInterval",
    ] as const) {
      let value = this[key];
      Object.defineProperty(this, key, {
        configurable: true,
        enumerable: true,
        get: () => value,
        set: (next: number) => {
          if (value !== next) {
            value = next;
            this.persistRelational(false, "values");
          }
        },
      });
    }
    let tradingHalted = this.tradingHalted;
    Object.defineProperty(this, "tradingHalted", {
      configurable: true,
      enumerable: true,
      get: () => tradingHalted,
      set: (next: boolean) => {
        if (typeof next !== "boolean") {
          throw new TypeError("Invalid trading halt state");
        }
        if (tradingHalted !== next) {
          tradingHalted = next;
          this.persistRelational(false, "values");
        }
      },
    });
    this.hydrating = true;
    this.lastBeacon = this.currentBeacon();
    this.hydrating = false;
    this.load();
  }

  public getPlayer(playerId: number): PlayerState {
    if (
      !Number.isSafeInteger(playerId) ||
      (playerId <= 0 && playerId !== PROMOTIONAL_ACCOUNT_ID)
    ) {
      throw new RangeError(`Invalid player id: ${playerId}`);
    }

    let player = this.players.get(playerId);
    if (!player) {
      player = {
        orders: new Map(),
        meat: 0,
        items: new Map(),
        surplusMeat: 0,
        surplusItems: new Map(),
        transactions: [],
      };
      this.players.set(playerId, player);
    }

    return this.players.get(playerId)!;
  }

  public setPlayerName(playerId: number, name: string): void {
    if (typeof name !== "string" || !name.trim()) {
      throw new TypeError(`Invalid player name for player ${playerId}`);
    }
    this.getPlayer(playerId).name = name.trim();
  }

  public getPlayerLabel(playerId: number): string {
    if (playerId === PROMOTIONAL_ACCOUNT_ID) {
      return "PROMOTIONAL (bot-owned)";
    }
    const name = this.getPlayer(playerId).name ?? "Unknown player";
    return `${name} (Player ${playerId})`;
  }

  public getOwnedMeat(totalMeat: number): number {
    if (!Number.isSafeInteger(totalMeat) || totalMeat < 0) {
      throw new RangeError(`Invalid total meat: ${totalMeat}`);
    }
    const userMeat = [...this.players]
      .filter(([playerId]) => playerId !== PROMOTIONAL_ACCOUNT_ID)
      .reduce((total, [, player]) => total + player.meat, 0);
    if (!Number.isSafeInteger(userMeat) || userMeat > totalMeat) {
      throw new RangeError(
        `Stored user meat (${userMeat}) exceeds bot meat (${totalMeat})`,
      );
    }
    return totalMeat - userMeat;
  }

  public syncPromotionalAccount(totalMeat: number): number {
    const ownedMeat = this.getOwnedMeat(totalMeat);
    const account = this.getPlayer(PROMOTIONAL_ACCOUNT_ID);
    const reservedMeat = [...account.orders.values()].reduce(
      (total, order) => total + order.meat,
      0,
    );
    if (!Number.isSafeInteger(reservedMeat) || reservedMeat > ownedMeat) {
      throw new RangeError(
        `Promotional orders reserve ${reservedMeat} meat but only ${ownedMeat} bot-owned meat is available`,
      );
    }
    account.meat = ownedMeat;
    account.surplusMeat = ownedMeat - reservedMeat;
    return ownedMeat - reservedMeat;
  }

  public createPromotionalBuyOrder(
    totalMeat: number,
    itemId: number,
    price: number,
    requestedQuantity: number | undefined,
    timestamp: Date,
  ): { quantity: number; allocatedMeat: number; releasedMeat: number } {
    if (this.tradingHalted) {
      throw new Error("Trading is halted");
    }
    if (
      !Number.isSafeInteger(itemId) ||
      itemId <= 0 ||
      !Number.isSafeInteger(price) ||
      price < MIN_BUY_ORDER_PRICE ||
      price > MAX_BUY_ORDER_PRICE ||
      (requestedQuantity !== undefined &&
        (!Number.isSafeInteger(requestedQuantity) || requestedQuantity <= 0)) ||
      Number.isNaN(timestamp.getTime())
    ) {
      throw new RangeError("Invalid promotional buy order");
    }
    const availableMeat = this.syncPromotionalAccount(totalMeat);
    const account = this.getPlayer(PROMOTIONAL_ACCOUNT_ID);
    const existing = account.orders.get(itemId);
    const releasedMeat = existing?.meat ?? 0;
    const replacementAvailable = availableMeat + releasedMeat;
    const quantity =
      requestedQuantity ?? Math.floor(replacementAvailable / price);
    if (quantity <= 0) {
      throw new RangeError(
        `Promotional account does not have enough own meat to fund an item at ${price.toLocaleString()} meat each`,
      );
    }
    const allocatedMeat = quantity * price;
    if (
      !Number.isSafeInteger(allocatedMeat) ||
      allocatedMeat > replacementAvailable
    ) {
      throw new RangeError("Promotional order allocation exceeds safe limits");
    }
    account.orders.set(itemId, {
      meat: allocatedMeat,
      price,
      lastModified: timestamp.toISOString(),
    });
    account.surplusMeat =
      account.meat -
      [...account.orders.values()].reduce(
        (total, order) => total + order.meat,
        0,
      );
    return { quantity, allocatedMeat, releasedMeat };
  }

  public unallocatePromotionalAssets(
    totalMeat: number,
    timestamp = new Date(),
  ): {
    meat: number;
    items: Map<number, number>;
  } {
    if (Number.isNaN(timestamp.getTime())) {
      throw new RangeError("Invalid promotional unallocation timestamp");
    }
    this.syncPromotionalAccount(totalMeat);
    const account = this.getPlayer(PROMOTIONAL_ACCOUNT_ID);
    const reservedMeat = [...account.orders.values()].reduce(
      (total, order) => total + order.meat,
      0,
    );
    if (reservedMeat > account.meat) {
      throw new RangeError("Promotional orders exceed their allocated meat");
    }

    const meat = account.meat - reservedMeat;
    const items = new Map(
      [...account.items].filter(([, quantity]) => quantity > 0),
    );
    for (const [itemId, quantity] of items) {
      if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw new RangeError(
          `Invalid promotional item quantity for item ${itemId}`,
        );
      }
    }
    account.meat = reservedMeat;
    account.surplusMeat = 0;
    for (const [itemId, quantity] of items) {
      let remaining = quantity;
      for (const transaction of account.transactions) {
        if (transaction.type !== "bought" || transaction.itemId !== itemId) {
          continue;
        }
        const unallocated = Math.min(remaining, transaction.remainingQuantity);
        transaction.remainingQuantity -= unallocated;
        remaining -= unallocated;
        if (remaining === 0) {
          break;
        }
      }
      account.items.delete(itemId);
      account.surplusItems.delete(itemId);
    }
    account.transactions = account.transactions.filter(
      (transaction) =>
        transaction.type !== "bought" || transaction.remainingQuantity > 0,
    );
    if (meat > 0 || items.size > 0) {
      this.pendingAuditTransactions.push({
        type: "unallocated",
        playerId: PROMOTIONAL_ACCOUNT_ID,
        timestamp: timestamp.toISOString(),
        meat,
        items: Object.fromEntries(items),
      });
    }
    return { meat, items };
  }

  public load(): void {
    const initialized = this.database
      .prepare("SELECT 1 FROM state_values WHERE key = 'initialized'")
      .get();
    const previousDocument = this.hasTable("state_documents")
      ? (this.database
          .prepare("SELECT payload FROM state_documents WHERE id = 1")
          .get() as { payload: string } | undefined)
      : undefined;
    const legacyStateFile =
      !initialized &&
      !previousDocument &&
      this.legacyStateFile &&
      path.resolve(this.legacyStateFile) !== path.resolve(this.stateFile) &&
      fs.existsSync(this.legacyStateFile)
        ? this.legacyStateFile
        : undefined;
    if (initialized) {
      this.loadJson(this.readRelationalState());
      return;
    }
    const stateJson =
      previousDocument?.payload ??
      (legacyStateFile ? fs.readFileSync(legacyStateFile, "utf8") : undefined);
    if (stateJson === undefined) {
      this.loadJson('{"players":{}}');
      this.persistRelational();
      return;
    }
    this.loadJson(stateJson);
    this.persistRelational(Boolean(previousDocument));
    if (legacyStateFile) {
      this.migratedLegacyState = true;
    }
  }

  private reset(): void {
    this.players.clear();
    this.tradingHalted = false;
    this.helpQueue.length = 0;
    this.ordersQueue.length = 0;
    this.withdrawQueue.length = 0;
    this.balanceQueue.length = 0;
    this.forceWithdrawQueue.length = 0;
    this.lastBeacon = this.currentBeacon();
    this.lastChatPoll = 0;
    this.lastWithdrawalInterval = -1;
    this.lastLedgerLogInterval = -1;
    this.pendingAuditTransactions.length = 0;
    this.processedKmailIds.clear();
    this.pendingKmailActions.clear();
    this.pendingChatBuyOrders.clear();
    this.seenChatBuyOrderIds.clear();
    this.pendingKmailReplies.clear();
    this.pendingOperatorNotifications.clear();
    this.cancelQueue.length = 0;
  }

  private hasTable(tableName: string): boolean {
    return Boolean(
      this.database
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        )
        .get(tableName),
    );
  }

  private readRelationalState(): string {
    return TraderState.readDatabaseJson(this.database);
  }

  public static readDatabaseJson(database: Database.Database): string {
    const stored: Record<string, unknown> = {
      players: {},
      pendingAuditTransactions: [],
      processedKmailIds: [],
      pendingKmailActions: {},
      pendingChatBuyOrders: {},
      seenChatBuyOrderIds: [],
      pendingKmailReplies: {},
      pendingOperatorNotifications: {},
      cancelQueue: [],
      chatQueues: {},
    };
    const players = stored.players as Record<string, Record<string, unknown>>;
    const values = database
      .prepare("SELECT key, value FROM state_values")
      .all() as { key: string; value: string }[];
    for (const { key, value } of values) {
      if (key !== "initialized") stored[key] = JSON.parse(value) as unknown;
    }

    const playerRows = database
      .prepare(
        "SELECT player_id, name, meat, surplus_meat FROM players ORDER BY player_id",
      )
      .all() as {
      player_id: number;
      name: string | null;
      meat: number;
      surplus_meat: number;
    }[];
    for (const player of playerRows) {
      players[String(player.player_id)] = {
        ...(player.name === null ? {} : { name: player.name }),
        meat: player.meat,
        surplusMeat: player.surplus_meat,
        orders: {},
        items: {},
        surplusItems: {},
        transactions: [],
      };
    }
    const orders = database
      .prepare(
        "SELECT player_id, item_id, meat, price, last_modified FROM buy_orders ORDER BY player_id, item_id",
      )
      .all() as {
      player_id: number;
      item_id: number;
      meat: number;
      price: number;
      last_modified: string;
    }[];
    for (const order of orders) {
      const player = players[String(order.player_id)]!;
      (player.orders as Record<string, unknown>)[String(order.item_id)] = {
        meat: order.meat,
        price: order.price,
        lastModified: order.last_modified,
      };
    }
    const items = database
      .prepare(
        "SELECT player_id, item_id, quantity, surplus_quantity FROM player_items ORDER BY player_id, item_id",
      )
      .all() as {
      player_id: number;
      item_id: number;
      quantity: number;
      surplus_quantity: number;
    }[];
    for (const item of items) {
      const player = players[String(item.player_id)]!;
      (player.items as Record<string, unknown>)[String(item.item_id)] =
        item.quantity;
      if (item.surplus_quantity > 0) {
        (player.surplusItems as Record<string, unknown>)[String(item.item_id)] =
          item.surplus_quantity;
      }
    }
    const playerTransactions = database
      .prepare(
        "SELECT player_id, transaction_json FROM player_transactions ORDER BY player_id, position",
      )
      .all() as { player_id: number; transaction_json: string }[];
    for (const row of playerTransactions) {
      (players[String(row.player_id)]!.transactions as unknown[]).push(
        JSON.parse(row.transaction_json) as unknown,
      );
    }
    stored.pendingAuditTransactions = database
      .prepare(
        "SELECT transaction_json FROM audit_transactions ORDER BY position",
      )
      .all()
      .map(
        (row) =>
          JSON.parse(
            (row as { transaction_json: string }).transaction_json,
          ) as unknown,
      );
    stored.processedKmailIds = database
      .prepare("SELECT kmail_id FROM processed_kmails ORDER BY position")
      .all()
      .map((row) => (row as { kmail_id: number }).kmail_id);
    stored.pendingKmailActions = Object.fromEntries(
      (
        database
          .prepare(
            "SELECT kmail_id, action FROM pending_kmail_actions ORDER BY kmail_id",
          )
          .all() as { kmail_id: number; action: KmailAction }[]
      ).map(({ kmail_id, action }) => [String(kmail_id), action]),
    );
    stored.pendingChatBuyOrders = Object.fromEntries(
      (
        database
          .prepare(
            "SELECT request_id, request FROM pending_chat_buy_orders ORDER BY request_id",
          )
          .all() as { request_id: string; request: string }[]
      ).map(({ request_id, request }) => [
        request_id,
        JSON.parse(request) as unknown,
      ]),
    );
    stored.seenChatBuyOrderIds = database
      .prepare(
        "SELECT request_id FROM seen_chat_buy_order_ids ORDER BY position",
      )
      .all()
      .map((row) => (row as { request_id: string }).request_id);
    stored.pendingKmailReplies = Object.fromEntries(
      (
        database
          .prepare(
            "SELECT reply_id, reply FROM pending_kmail_replies ORDER BY reply_id",
          )
          .all() as { reply_id: string; reply: string }[]
      ).map(({ reply_id, reply }) => [reply_id, JSON.parse(reply) as unknown]),
    );
    stored.pendingOperatorNotifications = Object.fromEntries(
      (
        database
          .prepare(
            "SELECT notification_id, message FROM pending_operator_notifications ORDER BY notification_id",
          )
          .all() as { notification_id: string; message: string }[]
      ).map(({ notification_id, message }) => [notification_id, message]),
    );
    stored.cancelQueue = database
      .prepare(
        "SELECT player_id, player_name, item FROM cancel_queue ORDER BY position",
      )
      .all()
      .map((row) => {
        const request = row as {
          player_id: number;
          player_name: string | null;
          item: string;
        };
        return {
          playerId: request.player_id,
          ...(request.player_name === null
            ? {}
            : { playerName: request.player_name }),
          item: request.item,
        };
      });
    const chatQueues = stored.chatQueues as Partial<
      Record<ChatCommand, number[]>
    >;
    for (const command of [
      "help",
      "orders",
      "withdraw",
      "balance",
      "forcewithdraw",
    ] as const) {
      chatQueues[command] = database
        .prepare(
          "SELECT player_id FROM chat_queue WHERE command = ? ORDER BY position",
        )
        .all(command)
        .map((row) => (row as { player_id: number }).player_id);
    }
    return JSON.stringify(stored);
  }

  private persistRelational(
    dropLegacyDocument = false,
    group: PersistGroup | "all" = "all",
  ): void {
    if (this.hydrating || this.database.open === false) return;
    const includes = (...groups: PersistGroup[]): boolean =>
      group === "all" || groups.includes(group);
    const write = this.database.transaction(() => {
      if (includes("values")) {
        const valueInsert = this.database.prepare(
          `INSERT INTO state_values (key, value) VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        );
        for (const [key, value] of Object.entries({
          tradingHalted: this.tradingHalted,
          lastBeacon: this.lastBeacon,
          lastChatPoll: this.lastChatPoll,
          lastWithdrawalInterval: this.lastWithdrawalInterval,
          lastLedgerLogInterval: this.lastLedgerLogInterval,
        })) {
          valueInsert.run(key, JSON.stringify(value));
        }
        valueInsert.run("initialized", JSON.stringify(true));
      }

      if (includes("players")) {
        this.database.exec("DELETE FROM players");
        const playerInsert = this.database.prepare(
          "INSERT INTO players (player_id, name, meat, surplus_meat) VALUES (?, ?, ?, ?)",
        );
        const orderInsert = this.database.prepare(
          "INSERT INTO buy_orders (player_id, item_id, meat, price, last_modified) VALUES (?, ?, ?, ?, ?)",
        );
        const itemInsert = this.database.prepare(
          "INSERT INTO player_items (player_id, item_id, quantity, surplus_quantity) VALUES (?, ?, ?, ?)",
        );
        const transactionInsert = this.database.prepare(
          "INSERT INTO player_transactions (player_id, position, transaction_json) VALUES (?, ?, ?)",
        );
        for (const [playerId, player] of this.players) {
          playerInsert.run(
            playerId,
            player.name ?? null,
            player.meat,
            player.surplusMeat,
          );
          for (const [itemId, order] of player.orders) {
            orderInsert.run(
              playerId,
              itemId,
              order.meat,
              order.price,
              order.lastModified,
            );
          }
          const itemIds = new Set([
            ...player.items.keys(),
            ...player.surplusItems.keys(),
          ]);
          for (const itemId of itemIds) {
            itemInsert.run(
              playerId,
              itemId,
              player.items.get(itemId) ?? 0,
              player.surplusItems.get(itemId) ?? 0,
            );
          }
          player.transactions.forEach((transaction, position) => {
            transactionInsert.run(
              playerId,
              position,
              JSON.stringify(transaction),
            );
          });
        }
      }

      if (includes("audit")) {
        this.database.exec("DELETE FROM audit_transactions");
        const auditInsert = this.database.prepare(
          "INSERT INTO audit_transactions (position, transaction_json) VALUES (?, ?)",
        );
        this.pendingAuditTransactions.forEach((transaction, position) => {
          auditInsert.run(position, JSON.stringify(transaction));
        });
      }

      if (includes("processedKmails")) {
        this.database.exec("DELETE FROM processed_kmails");
        const processedInsert = this.database.prepare(
          "INSERT INTO processed_kmails (kmail_id, position) VALUES (?, ?)",
        );
        let position = 0;
        for (const kmailId of this.processedKmailIds) {
          processedInsert.run(kmailId, position++);
        }
      }

      if (includes("kmailActions")) {
        this.database.exec("DELETE FROM pending_kmail_actions");
        const actionInsert = this.database.prepare(
          "INSERT INTO pending_kmail_actions (kmail_id, action) VALUES (?, ?)",
        );
        for (const [kmailId, action] of this.pendingKmailActions) {
          actionInsert.run(kmailId, action);
        }
      }

      if (includes("chatBuyOrders")) {
        this.database.exec("DELETE FROM pending_chat_buy_orders");
        const chatOrderInsert = this.database.prepare(
          "INSERT INTO pending_chat_buy_orders (request_id, request) VALUES (?, ?)",
        );
        for (const [requestId, request] of this.pendingChatBuyOrders) {
          chatOrderInsert.run(requestId, JSON.stringify(request));
        }
      }

      if (includes("seenChatBuyOrders")) {
        this.database.exec("DELETE FROM seen_chat_buy_order_ids");
        const seenOrderInsert = this.database.prepare(
          "INSERT INTO seen_chat_buy_order_ids (request_id, position) VALUES (?, ?)",
        );
        let position = 0;
        for (const requestId of this.seenChatBuyOrderIds) {
          seenOrderInsert.run(requestId, position++);
        }
      }

      if (includes("kmailReplies")) {
        this.database.exec("DELETE FROM pending_kmail_replies");
        const replyInsert = this.database.prepare(
          "INSERT INTO pending_kmail_replies (reply_id, reply) VALUES (?, ?)",
        );
        for (const [replyId, reply] of this.pendingKmailReplies) {
          replyInsert.run(replyId, JSON.stringify(reply));
        }
      }

      if (includes("operatorNotifications")) {
        this.database.exec("DELETE FROM pending_operator_notifications");
        const notificationInsert = this.database.prepare(
          "INSERT INTO pending_operator_notifications (notification_id, message) VALUES (?, ?)",
        );
        for (const [notificationId, message] of this
          .pendingOperatorNotifications) {
          notificationInsert.run(notificationId, message);
        }
      }

      if (includes("cancelQueue")) {
        this.database.exec("DELETE FROM cancel_queue");
        const cancelInsert = this.database.prepare(
          "INSERT INTO cancel_queue (position, player_id, player_name, item) VALUES (?, ?, ?, ?)",
        );
        this.cancelQueue.forEach((request, position) => {
          cancelInsert.run(
            position,
            request.playerId,
            request.playerName ?? null,
            request.item,
          );
        });
      }

      if (includes("chatQueues")) {
        this.database.exec("DELETE FROM chat_queue");
        const chatQueueInsert = this.database.prepare(
          "INSERT INTO chat_queue (command, position, player_id) VALUES (?, ?, ?)",
        );
        const chatQueues: Record<ChatCommand, number[]> = {
          help: this.helpQueue,
          orders: this.ordersQueue,
          withdraw: this.withdrawQueue,
          balance: this.balanceQueue,
          forcewithdraw: this.forceWithdrawQueue,
        };
        for (const [command, queue] of Object.entries(chatQueues)) {
          queue.forEach((playerId, position) => {
            chatQueueInsert.run(command, position, playerId);
          });
        }
      }

      if (dropLegacyDocument) {
        this.database.exec("DROP TABLE IF EXISTS state_documents");
      }
    });
    try {
      write();
    } catch (error) {
      try {
        this.loadJson(this.readRelationalState());
      } catch (recoveryError) {
        throw new AggregateError(
          [error, recoveryError],
          "State persistence failed and the in-memory state could not be restored.",
        );
      }
      throw error;
    }
  }

  private loadJson(stateJson: string): void {
    const wasHydrating = this.hydrating;
    this.hydrating = true;
    try {
      this.loadJsonUnchecked(stateJson);
    } finally {
      this.hydrating = wasHydrating;
    }
  }

  private loadJsonUnchecked(stateJson: string): void {
    this.reset();
    const stored = JSON.parse(stateJson) as unknown;
    if (!isRecord(stored) || !isRecord(stored.players)) {
      throw new TypeError(`Invalid state file format: ${this.stateFile}`);
    }
    if (stored.lastBeacon !== undefined) {
      if (
        typeof stored.lastBeacon !== "number" ||
        !Number.isSafeInteger(stored.lastBeacon) ||
        stored.lastBeacon < 0
      ) {
        throw new TypeError(`Invalid beacon state: ${this.stateFile}`);
      }
      this.lastBeacon =
        stored.lastBeacon < 1_000_000_000_000
          ? this.currentBeacon()
          : stored.lastBeacon;
    }
    if (stored.lastChatPoll !== undefined) {
      if (
        typeof stored.lastChatPoll !== "number" ||
        !Number.isSafeInteger(stored.lastChatPoll) ||
        stored.lastChatPoll < 0
      ) {
        throw new TypeError(`Invalid chat poll state: ${this.stateFile}`);
      }
      this.lastChatPoll = stored.lastChatPoll;
    }
    if (stored.lastWithdrawalInterval !== undefined) {
      if (
        typeof stored.lastWithdrawalInterval !== "number" ||
        !Number.isSafeInteger(stored.lastWithdrawalInterval) ||
        stored.lastWithdrawalInterval < -1
      ) {
        throw new TypeError(`Invalid withdrawal state: ${this.stateFile}`);
      }
      this.lastWithdrawalInterval = stored.lastWithdrawalInterval;
    }
    if (stored.lastLedgerLogInterval !== undefined) {
      if (
        typeof stored.lastLedgerLogInterval !== "number" ||
        !Number.isSafeInteger(stored.lastLedgerLogInterval) ||
        stored.lastLedgerLogInterval < -1
      ) {
        throw new TypeError(`Invalid ledger log state: ${this.stateFile}`);
      }
      this.lastLedgerLogInterval = stored.lastLedgerLogInterval;
    }
    if (stored.tradingHalted !== undefined) {
      if (typeof stored.tradingHalted !== "boolean") {
        throw new TypeError(`Invalid trading halt state: ${this.stateFile}`);
      }
      this.tradingHalted = stored.tradingHalted;
    }
    for (const transaction of parseAuditTransactions(
      stored.pendingAuditTransactions,
    )) {
      this.pendingAuditTransactions.push(transaction);
    }
    if (stored.processedKmailIds !== undefined) {
      if (!Array.isArray(stored.processedKmailIds)) {
        throw new TypeError(`Invalid processed kmail ids: ${this.stateFile}`);
      }
      for (const id of stored.processedKmailIds) {
        if (!Number.isSafeInteger(id) || id <= 0) {
          throw new TypeError(`Invalid processed kmail id: ${this.stateFile}`);
        }
        this.processedKmailIds.add(id);
      }
    }
    if (stored.pendingKmailActions !== undefined) {
      if (!isRecord(stored.pendingKmailActions)) {
        throw new TypeError(`Invalid pending kmail actions: ${this.stateFile}`);
      }
      for (const [kmailIdText, action] of Object.entries(
        stored.pendingKmailActions,
      )) {
        const kmailId = parseId(kmailIdText, "kmail");
        if (action !== "create" && action !== "fulfill") {
          throw new TypeError(`Invalid pending action for kmail ${kmailId}`);
        }
        this.pendingKmailActions.set(kmailId, action);
      }
    }
    if (stored.pendingChatBuyOrders !== undefined) {
      if (!isRecord(stored.pendingChatBuyOrders)) {
        throw new TypeError(
          `Invalid pending chat buy orders: ${this.stateFile}`,
        );
      }
      for (const [id, request] of Object.entries(stored.pendingChatBuyOrders)) {
        if (
          !isRecord(request) ||
          request.id !== id ||
          typeof request.playerId !== "number" ||
          !Number.isSafeInteger(request.playerId) ||
          request.playerId <= 0 ||
          typeof request.playerName !== "string" ||
          typeof request.message !== "string" ||
          typeof request.timestamp !== "string"
        ) {
          throw new TypeError(`Invalid pending chat buy order ${id}`);
        }
        this.pendingChatBuyOrders.set(id, {
          id,
          playerId: request.playerId,
          playerName: request.playerName,
          message: request.message,
          timestamp: request.timestamp,
        });
      }
    }
    if (stored.seenChatBuyOrderIds !== undefined) {
      if (!Array.isArray(stored.seenChatBuyOrderIds)) {
        throw new TypeError(
          `Invalid seen chat buy order ids: ${this.stateFile}`,
        );
      }
      for (const id of stored.seenChatBuyOrderIds) {
        if (typeof id !== "string" || !id) {
          throw new TypeError(
            `Invalid seen chat buy order id: ${this.stateFile}`,
          );
        }
        this.seenChatBuyOrderIds.add(id);
      }
    }
    if (stored.pendingChatReplies !== undefined) {
      if (!isRecord(stored.pendingChatReplies)) {
        throw new TypeError(`Invalid pending chat replies: ${this.stateFile}`);
      }
      for (const [id, reply] of Object.entries(stored.pendingChatReplies)) {
        if (
          !id ||
          !isRecord(reply) ||
          typeof reply.playerId !== "number" ||
          !Number.isSafeInteger(reply.playerId) ||
          reply.playerId <= 0 ||
          typeof reply.message !== "string"
        ) {
          throw new TypeError(`Invalid pending chat reply ${id}`);
        }
        this.pendingKmailReplies.set(`chat-order:${id}`, {
          playerId: reply.playerId,
          message: reply.message,
        });
      }
    }
    if (stored.pendingKmailReplies !== undefined) {
      if (!isRecord(stored.pendingKmailReplies)) {
        throw new TypeError(`Invalid pending kmail replies: ${this.stateFile}`);
      }
      for (const [replyId, reply] of Object.entries(
        stored.pendingKmailReplies,
      )) {
        if (!/^(?:[1-9]\d*|chat-order:[a-f\d]{64})$/.test(replyId)) {
          throw new TypeError(`Invalid pending kmail reply id ${replyId}`);
        }
        if (
          !isRecord(reply) ||
          typeof reply.playerId !== "number" ||
          !Number.isSafeInteger(reply.playerId) ||
          reply.playerId <= 0 ||
          typeof reply.message !== "string"
        ) {
          throw new TypeError(`Invalid pending kmail reply ${replyId}`);
        }
        const pendingReply: PendingKmailReply = {
          playerId: reply.playerId,
          message: reply.message,
        };
        if (reply.items !== undefined) {
          if (!isRecord(reply.items)) {
            throw new TypeError(
              `Invalid attached items for kmail reply ${replyId}`,
            );
          }
          const items: Record<string, number> = {};
          for (const [itemIdText, quantity] of Object.entries(reply.items)) {
            const itemId = parseId(itemIdText, "item");
            if (
              typeof quantity !== "number" ||
              !Number.isSafeInteger(quantity) ||
              quantity <= 0
            ) {
              throw new TypeError(
                `Invalid attached item quantity for kmail reply ${replyId}`,
              );
            }
            items[String(itemId)] = quantity;
          }
          pendingReply.items = items;
        }
        this.pendingKmailReplies.set(replyId, pendingReply);
      }
    }
    if (stored.pendingOperatorNotifications !== undefined) {
      if (!isRecord(stored.pendingOperatorNotifications)) {
        throw new TypeError(
          `Invalid pending operator notifications: ${this.stateFile}`,
        );
      }
      for (const [notificationId, message] of Object.entries(
        stored.pendingOperatorNotifications,
      )) {
        if (!notificationId || typeof message !== "string") {
          throw new TypeError(
            `Invalid pending operator notification: ${this.stateFile}`,
          );
        }
        this.pendingOperatorNotifications.set(notificationId, message);
      }
    }
    if (stored.cancelQueue !== undefined) {
      if (!Array.isArray(stored.cancelQueue)) {
        throw new TypeError(`Invalid cancel queue: ${this.stateFile}`);
      }
      for (const request of stored.cancelQueue) {
        if (
          !isRecord(request) ||
          typeof request.playerId !== "number" ||
          !Number.isSafeInteger(request.playerId) ||
          request.playerId <= 0 ||
          typeof request.item !== "string" ||
          (request.playerName !== undefined &&
            typeof request.playerName !== "string")
        ) {
          throw new TypeError(`Invalid cancel queue entry: ${this.stateFile}`);
        }
        this.cancelQueue.push({
          playerId: request.playerId,
          ...(typeof request.playerName === "string"
            ? { playerName: request.playerName }
            : {}),
          item: request.item,
        });
      }
    }
    if (stored.chatQueues !== undefined) {
      if (!isRecord(stored.chatQueues)) {
        throw new TypeError(`Invalid chat queues: ${this.stateFile}`);
      }
      for (const command of [
        "help",
        "orders",
        "withdraw",
        "balance",
        "forcewithdraw",
      ] as const) {
        const queue = stored.chatQueues[command];
        if (queue === undefined) {
          continue;
        }
        if (!Array.isArray(queue)) {
          throw new TypeError(`Invalid ${command} queue: ${this.stateFile}`);
        }
        for (const playerId of queue) {
          if (
            typeof playerId !== "number" ||
            !Number.isSafeInteger(playerId) ||
            playerId <= 0
          ) {
            throw new TypeError(`Invalid player id in ${command} queue`);
          }
          this.queueFor(command).push(playerId);
        }
      }
    }

    for (const [playerIdText, player] of Object.entries(stored.players)) {
      const playerId =
        playerIdText === String(PROMOTIONAL_ACCOUNT_ID)
          ? PROMOTIONAL_ACCOUNT_ID
          : parseId(playerIdText, "player");
      if (
        !isRecord(player) ||
        (player.name !== undefined &&
          (typeof player.name !== "string" || !player.name.trim())) ||
        typeof player.meat !== "number" ||
        !isNonNegativeFinite(player.meat) ||
        !isRecord(player.orders) ||
        !isRecord(player.items)
      ) {
        throw new TypeError(`Invalid state for player ${playerId}`);
      }

      const orders = new Map<number, BuyOrder>();
      for (const [itemIdText, order] of Object.entries(player.orders)) {
        const itemId = parseId(itemIdText, "item");
        if (
          !isRecord(order) ||
          typeof order.meat !== "number" ||
          !isNonNegativeFinite(order.meat) ||
          typeof order.price !== "number" ||
          !isNonNegativeFinite(order.price) ||
          order.price < MIN_BUY_ORDER_PRICE ||
          order.price > MAX_BUY_ORDER_PRICE ||
          (order.lastModified !== undefined &&
            (typeof order.lastModified !== "string" ||
              Number.isNaN(Date.parse(order.lastModified))))
        ) {
          throw new TypeError(`Invalid buy order for item ${itemId}`);
        }
        orders.set(itemId, {
          meat: order.meat,
          price: order.price,
          lastModified:
            typeof order.lastModified === "string"
              ? order.lastModified
              : new Date(0).toISOString(),
        });
      }

      const items = new Map<number, number>();
      for (const [itemIdText, quantity] of Object.entries(player.items)) {
        const itemId = parseId(itemIdText, "item");
        if (typeof quantity !== "number" || !isNonNegativeFinite(quantity)) {
          throw new TypeError(`Invalid item quantity for item ${itemId}`);
        }
        items.set(itemId, quantity);
      }

      const surplusMeat = player.surplusMeat ?? 0;
      if (
        typeof surplusMeat !== "number" ||
        !Number.isSafeInteger(surplusMeat) ||
        surplusMeat < 0 ||
        surplusMeat > player.meat
      ) {
        throw new TypeError(`Invalid surplus meat for player ${playerId}`);
      }
      const surplusItems = new Map<number, number>();
      if (player.surplusItems !== undefined) {
        if (!isRecord(player.surplusItems)) {
          throw new TypeError(`Invalid surplus items for player ${playerId}`);
        }
        for (const [itemIdText, quantity] of Object.entries(
          player.surplusItems,
        )) {
          const itemId = parseId(itemIdText, "item");
          if (
            typeof quantity !== "number" ||
            !Number.isSafeInteger(quantity) ||
            quantity <= 0 ||
            quantity > (items.get(itemId) ?? 0)
          ) {
            throw new TypeError(`Invalid surplus quantity for item ${itemId}`);
          }
          surplusItems.set(itemId, quantity);
        }
      }

      const transactions = parseTransactions(player.transactions, playerId);
      this.players.set(playerId, {
        ...(typeof player.name === "string" ? { name: player.name } : {}),
        orders,
        meat: player.meat,
        items,
        surplusMeat,
        surplusItems,
        transactions,
      });
    }
  }

  public exportJson(): string {
    const players: StoredState["players"] = {};
    for (const [playerId, player] of this.players) {
      players[playerId] = {
        ...(player.name ? { name: player.name } : {}),
        orders: Object.fromEntries(player.orders),
        meat: player.meat,
        items: Object.fromEntries(player.items),
        transactions: player.transactions,
        surplusMeat: player.surplusMeat,
        surplusItems: Object.fromEntries(player.surplusItems),
      };
    }

    return JSON.stringify(
      {
        players,
        tradingHalted: this.tradingHalted,
        lastBeacon: this.lastBeacon,
        lastChatPoll: this.lastChatPoll,
        lastWithdrawalInterval: this.lastWithdrawalInterval,
        lastLedgerLogInterval: this.lastLedgerLogInterval,
        pendingAuditTransactions: this.pendingAuditTransactions,
        processedKmailIds: [...this.processedKmailIds],
        pendingKmailActions: Object.fromEntries(this.pendingKmailActions),
        pendingChatBuyOrders: Object.fromEntries(this.pendingChatBuyOrders),
        seenChatBuyOrderIds: [...this.seenChatBuyOrderIds],
        pendingKmailReplies: Object.fromEntries(this.pendingKmailReplies),
        pendingOperatorNotifications: Object.fromEntries(
          this.pendingOperatorNotifications,
        ),
        cancelQueue: this.cancelQueue,
        chatQueues: {
          help: this.helpQueue,
          orders: this.ordersQueue,
          withdraw: this.withdrawQueue,
          balance: this.balanceQueue,
          forcewithdraw: this.forceWithdrawQueue,
        },
      } satisfies StoredState,
      null,
      2,
    );
  }

  public importJson(stateJson: string): void {
    const previousState = this.exportJson();
    try {
      this.loadJson(stateJson);
      this.persistRelational();
    } catch (error) {
      this.loadJson(previousState);
      throw error;
    }
  }

  public close(): void {
    this.database.close();
  }

  public enqueueChatRequest(command: ChatCommand, playerId: number): void {
    if (!Number.isSafeInteger(playerId) || playerId <= 0) {
      throw new RangeError(`Invalid player id: ${playerId}`);
    }
    this.queueFor(command).push(playerId);
  }

  public enqueueCancelRequest(
    playerId: number,
    item: string,
    playerName?: string,
  ): void {
    if (
      !Number.isSafeInteger(playerId) ||
      playerId <= 0 ||
      typeof item !== "string" ||
      !item.trim() ||
      (playerName !== undefined && typeof playerName !== "string")
    ) {
      throw new TypeError("Invalid cancel request");
    }
    this.cancelQueue.push({
      playerId,
      ...(playerName?.trim() ? { playerName: playerName.trim() } : {}),
      item: item.trim(),
    });
  }

  public completeCancelRequest(request: CancelRequest): void {
    if (this.cancelQueue[0] !== request) {
      throw new Error("Unexpected cancel queue entry");
    }
    this.cancelQueue.shift();
  }

  public recordPurchase(
    playerId: number,
    itemId: number,
    quantity: number,
    price: number,
    timestamp = new Date(),
    options: {
      recordAudit?: boolean;
      reservedMeat?: number;
      selfDealing?: boolean;
    } = {},
  ): void {
    validateTrade(playerId, itemId, quantity, price, timestamp);
    const player = this.getPlayer(playerId);
    const totalPrice = quantity * price;
    const recordAudit = options.recordAudit ?? true;
    const reservedMeat = options.reservedMeat ?? 0;
    const selfDealing = options.selfDealing ?? false;
    if (
      !Number.isSafeInteger(reservedMeat) ||
      reservedMeat < 0 ||
      reservedMeat > totalPrice
    ) {
      throw new RangeError("Invalid reserved meat applied to purchase");
    }
    if (selfDealing && reservedMeat !== totalPrice) {
      throw new RangeError(
        "Self-dealing purchases must be fully funded by reserved order meat",
      );
    }
    if (player.meat < totalPrice) {
      throw new RangeError(
        `Player ${playerId} does not have enough stored meat`,
      );
    }
    if (quantity > Number.MAX_SAFE_INTEGER - (player.items.get(itemId) ?? 0)) {
      throw new RangeError(`Purchase quantity for item ${itemId} is too large`);
    }
    const saleProceeds = player.transactions.reduce(
      (total, transaction) =>
        transaction.type === "sold" ? total + transaction.remainingMeat : total,
      0,
    );
    const unreservedPrice = selfDealing ? 0 : totalPrice - reservedMeat;
    if (saleProceeds + player.surplusMeat < unreservedPrice) {
      throw new RangeError(
        `Player ${playerId} does not have enough accounted meat to fund the purchase`,
      );
    }

    const spentSurplus = Math.min(player.surplusMeat, unreservedPrice);
    player.surplusMeat -= spentSurplus;
    let remainingSaleProceeds = unreservedPrice - spentSurplus;
    for (const transaction of player.transactions) {
      if (transaction.type !== "sold") {
        continue;
      }
      const consumed = Math.min(
        remainingSaleProceeds,
        transaction.remainingMeat,
      );
      transaction.remainingMeat -= consumed;
      remainingSaleProceeds -= consumed;
      if (remainingSaleProceeds === 0) {
        break;
      }
    }
    if (!selfDealing) {
      player.meat -= totalPrice;
    }
    player.items.set(itemId, (player.items.get(itemId) ?? 0) + quantity);
    player.transactions.push({
      type: "bought",
      itemId,
      timestamp: timestamp.toISOString(),
      price,
      quantity,
      remainingQuantity: quantity,
    });
    if (recordAudit) {
      this.pendingAuditTransactions.push({
        type: "bought",
        playerId,
        itemId,
        timestamp: timestamp.toISOString(),
        price,
        quantity,
      });
    }
  }

  public recordSale(
    playerId: number,
    itemId: number,
    quantity: number,
    price: number,
    timestamp = new Date(),
    recordAudit = true,
  ): void {
    validateTrade(playerId, itemId, quantity, price, timestamp);
    const player = this.getPlayer(playerId);
    const itemQuantity = player.items.get(itemId) ?? 0;
    if (itemQuantity < quantity) {
      throw new RangeError(
        `Player ${playerId} does not have enough item ${itemId}`,
      );
    }
    const meat = quantity * price;
    if (!Number.isSafeInteger(meat)) {
      throw new RangeError("Sale proceeds exceed the safe integer range");
    }
    if (meat > Number.MAX_SAFE_INTEGER - player.meat) {
      throw new RangeError("Sale proceeds exceed the safe integer range");
    }

    const boughtQuantity = player.transactions.reduce(
      (total, transaction) =>
        transaction.type === "bought" && transaction.itemId === itemId
          ? total + transaction.remainingQuantity
          : total,
      0,
    );
    const spentSurplus = Math.max(0, quantity - boughtQuantity);
    const surplusQuantity = player.surplusItems.get(itemId) ?? 0;
    if (spentSurplus > surplusQuantity) {
      throw new RangeError(
        `Player ${playerId} does not have enough accounted item ${itemId} to sell`,
      );
    }

    let remainingSoldQuantity = quantity;
    for (const transaction of player.transactions) {
      if (transaction.type !== "bought" || transaction.itemId !== itemId) {
        continue;
      }
      const consumed = Math.min(
        remainingSoldQuantity,
        transaction.remainingQuantity,
      );
      transaction.remainingQuantity -= consumed;
      remainingSoldQuantity -= consumed;
      if (remainingSoldQuantity === 0) {
        break;
      }
    }
    if (spentSurplus > 0) {
      const remainingSurplus = surplusQuantity - spentSurplus;
      if (remainingSurplus > 0) {
        player.surplusItems.set(itemId, remainingSurplus);
      } else {
        player.surplusItems.delete(itemId);
      }
    }

    const remainingQuantity = itemQuantity - quantity;
    if (remainingQuantity > 0) {
      player.items.set(itemId, remainingQuantity);
    } else {
      player.items.delete(itemId);
    }
    player.meat += meat;
    player.transactions.push({
      type: "sold",
      itemId,
      timestamp: timestamp.toISOString(),
      price,
      quantity,
      meat,
      remainingMeat: meat,
    });
    if (recordAudit) {
      this.pendingAuditTransactions.push({
        type: "sold",
        playerId,
        itemId,
        timestamp: timestamp.toISOString(),
        price,
        quantity,
        meat,
      });
    }
  }

  public recordTradeAudit(
    sellerId: number,
    buyerId: number,
    itemId: number,
    quantity: number,
    price: number,
    timestamp: Date,
  ): void {
    if (
      !Number.isSafeInteger(sellerId) ||
      sellerId <= 0 ||
      !Number.isSafeInteger(buyerId) ||
      (buyerId <= 0 && buyerId !== PROMOTIONAL_ACCOUNT_ID) ||
      sellerId === buyerId
    ) {
      throw new RangeError("Invalid trade participants");
    }
    validateTrade(sellerId, itemId, quantity, price, timestamp);
    this.pendingAuditTransactions.push({
      type: "trade",
      sellerId,
      buyerId,
      itemId,
      timestamp: timestamp.toISOString(),
      price,
      quantity,
    });
  }

  public recordWithdrawal(
    playerId: number,
    meat: number,
    items: ReadonlyMap<number, number>,
    timestamp = new Date(),
  ): void {
    this.recordAssetTransfer("withdrawn", playerId, meat, items, timestamp);
  }

  public recordSent(
    playerId: number,
    meat: number,
    items: ReadonlyMap<number, number>,
    surplus: { meat: number; items: ReadonlyMap<number, number> },
    timestamp = new Date(),
  ): void {
    const player = this.getPlayer(playerId);
    if (
      !Number.isSafeInteger(surplus.meat) ||
      surplus.meat < 0 ||
      surplus.meat > meat ||
      surplus.meat > player.surplusMeat
    ) {
      throw new RangeError(`Invalid surplus meat sent for player ${playerId}`);
    }
    for (const [itemId, quantity] of surplus.items) {
      if (
        !Number.isSafeInteger(itemId) ||
        itemId <= 0 ||
        !Number.isSafeInteger(quantity) ||
        quantity <= 0 ||
        quantity > (items.get(itemId) ?? 0) ||
        quantity > (player.surplusItems.get(itemId) ?? 0)
      ) {
        throw new RangeError(
          `Invalid surplus quantity sent for item ${itemId}`,
        );
      }
    }
    this.recordAssetTransfer("sent", playerId, meat, items, timestamp);
    player.surplusMeat -= surplus.meat;
    for (const [itemId, quantity] of surplus.items) {
      const remaining = (player.surplusItems.get(itemId) ?? 0) - quantity;
      if (remaining > 0) {
        player.surplusItems.set(itemId, remaining);
      } else {
        player.surplusItems.delete(itemId);
      }
    }
  }

  public recordSurplus(
    playerId: number,
    meat: number,
    items: ReadonlyMap<number, number>,
    timestamp = new Date(),
    recordAudit = true,
  ): void {
    if (!Number.isSafeInteger(playerId) || playerId <= 0) {
      throw new RangeError(`Invalid player id: ${playerId}`);
    }
    if (!Number.isSafeInteger(meat) || meat < 0) {
      throw new RangeError(`Invalid surplus meat: ${meat}`);
    }
    if (Number.isNaN(timestamp.getTime())) {
      throw new RangeError("Invalid surplus timestamp");
    }

    const player = this.getPlayer(playerId);
    if (meat > Number.MAX_SAFE_INTEGER - player.meat) {
      throw new RangeError(`Surplus meat exceeds the safe integer range`);
    }
    if (meat > Number.MAX_SAFE_INTEGER - player.surplusMeat) {
      throw new RangeError(`Surplus meat exceeds the safe integer range`);
    }
    for (const [itemId, quantity] of items) {
      if (
        !Number.isSafeInteger(itemId) ||
        itemId <= 0 ||
        !Number.isSafeInteger(quantity) ||
        quantity <= 0
      ) {
        throw new RangeError(`Invalid surplus item ${itemId}: ${quantity}`);
      }
      if (
        quantity > Number.MAX_SAFE_INTEGER - (player.items.get(itemId) ?? 0) ||
        quantity >
          Number.MAX_SAFE_INTEGER - (player.surplusItems.get(itemId) ?? 0)
      ) {
        throw new RangeError(
          `Surplus quantity for item ${itemId} is too large`,
        );
      }
    }

    player.meat += meat;
    player.surplusMeat += meat;
    for (const [itemId, quantity] of items) {
      player.items.set(itemId, (player.items.get(itemId) ?? 0) + quantity);
      player.surplusItems.set(
        itemId,
        (player.surplusItems.get(itemId) ?? 0) + quantity,
      );
    }
    if (recordAudit) {
      this.recordSurplusAudit(playerId, meat, items, timestamp);
    }
  }

  public recordSurplusAudit(
    playerId: number,
    meat: number,
    items: ReadonlyMap<number, number>,
    timestamp: Date,
  ): void {
    if (
      !Number.isSafeInteger(playerId) ||
      playerId <= 0 ||
      !Number.isSafeInteger(meat) ||
      meat < 0 ||
      Number.isNaN(timestamp.getTime())
    ) {
      throw new RangeError("Invalid surplus audit entry");
    }
    for (const [itemId, quantity] of items) {
      if (
        !Number.isSafeInteger(itemId) ||
        itemId <= 0 ||
        !Number.isSafeInteger(quantity) ||
        quantity <= 0
      ) {
        throw new RangeError(`Invalid surplus audit item ${itemId}`);
      }
    }
    if (meat === 0 && items.size === 0) {
      return;
    }
    this.pendingAuditTransactions.push({
      type: "surplus",
      playerId,
      timestamp: timestamp.toISOString(),
      meat,
      items: Object.fromEntries(items),
    });
  }

  public markKmailProcessed(kmailId: number, reply?: PendingKmailReply): void {
    if (!Number.isSafeInteger(kmailId) || kmailId <= 0) {
      throw new RangeError(`Invalid kmail id: ${kmailId}`);
    }
    if (
      reply &&
      (!Number.isSafeInteger(reply.playerId) ||
        reply.playerId <= 0 ||
        typeof reply.message !== "string")
    ) {
      throw new TypeError(`Invalid reply for kmail ${kmailId}`);
    }
    if (reply?.items !== undefined) {
      for (const [itemIdText, quantity] of Object.entries(reply.items)) {
        const itemId = Number(itemIdText);
        if (
          !Number.isSafeInteger(itemId) ||
          itemId <= 0 ||
          !Number.isSafeInteger(quantity) ||
          quantity <= 0
        ) {
          throw new TypeError(`Invalid attached items for kmail ${kmailId}`);
        }
      }
    }
    this.processedKmailIds.add(kmailId);
    if (reply) {
      this.pendingKmailReplies.set(String(kmailId), reply);
    }
  }

  public queueKmailAction(kmailId: number, action: KmailAction): void {
    if (
      !Number.isSafeInteger(kmailId) ||
      kmailId <= 0 ||
      (action !== "create" && action !== "fulfill")
    ) {
      throw new TypeError("Invalid pending kmail action");
    }
    const existing = this.pendingKmailActions.get(kmailId);
    if (existing && existing !== action) {
      throw new Error(
        `Kmail ${kmailId} already has a different pending action`,
      );
    }
    this.pendingKmailActions.set(kmailId, action);
  }

  public completeKmailAction(kmailId: number): void {
    this.pendingKmailActions.delete(kmailId);
  }

  public enqueueChatBuyOrder(request: ChatBuyOrderRequest): void {
    if (
      !request.id ||
      !Number.isSafeInteger(request.playerId) ||
      request.playerId <= 0 ||
      typeof request.playerName !== "string" ||
      typeof request.message !== "string" ||
      typeof request.timestamp !== "string"
    ) {
      throw new TypeError("Invalid chat buy order request");
    }
    if (this.seenChatBuyOrderIds.has(request.id)) {
      return;
    }
    this.seenChatBuyOrderIds.add(request.id);
    this.pendingChatBuyOrders.set(request.id, request);
    while (this.seenChatBuyOrderIds.size > 1000) {
      const oldestId = [...this.seenChatBuyOrderIds].find(
        (id) =>
          !this.pendingChatBuyOrders.has(id) &&
          !this.pendingKmailReplies.has(`chat-order:${id}`),
      );
      if (oldestId === undefined) {
        break;
      }
      this.seenChatBuyOrderIds.delete(oldestId);
    }
  }

  public completeChatBuyOrder(id: string): void {
    this.pendingChatBuyOrders.delete(id);
  }

  public queueKmailReply(
    id: string,
    reply: { playerId: number; message: string },
  ): void {
    if (
      !id ||
      !Number.isSafeInteger(reply.playerId) ||
      reply.playerId <= 0 ||
      typeof reply.message !== "string"
    ) {
      throw new TypeError("Invalid kmail reply");
    }
    this.pendingKmailReplies.set(id, reply);
  }

  public completeKmailReply(kmailId: number | string): void {
    this.pendingKmailReplies.delete(String(kmailId));
  }

  public queueOperatorNotification(id: string, message: string): void {
    if (!id || !message) {
      throw new TypeError("Operator notification id and message are required");
    }
    this.pendingOperatorNotifications.set(id, message);
  }

  public completeOperatorNotification(id: string): void {
    this.pendingOperatorNotifications.delete(id);
  }

  public createBuyOrderFromSurplus(
    playerId: number,
    itemId: number,
    meat: number,
    price: number,
    timestamp: Date,
    additionalSurplusMeat = 0,
  ): number {
    if (this.tradingHalted) {
      throw new Error("Trading is halted");
    }
    if (
      !Number.isSafeInteger(itemId) ||
      itemId <= 0 ||
      !Number.isSafeInteger(meat) ||
      meat <= 0 ||
      !Number.isSafeInteger(additionalSurplusMeat) ||
      additionalSurplusMeat < 0 ||
      !Number.isSafeInteger(price) ||
      price < MIN_BUY_ORDER_PRICE ||
      price > MAX_BUY_ORDER_PRICE ||
      Number.isNaN(timestamp.getTime())
    ) {
      throw new RangeError("Invalid buy order");
    }
    const player = this.getPlayer(playerId);
    const quantity = Math.floor(meat / price);
    if (quantity <= 0) {
      throw new RangeError("Buy order meat must cover at least one item");
    }
    const allocatedMeat = quantity * price;
    if (!Number.isSafeInteger(allocatedMeat) || allocatedMeat > meat) {
      throw new RangeError("Buy order allocation exceeds available meat");
    }
    const existing = player.orders.get(itemId);
    const releasedMeat = existing?.meat ?? 0;
    const totalMeat = player.surplusMeat + additionalSurplusMeat;
    const availableMeat = totalMeat + releasedMeat;
    if (
      !Number.isSafeInteger(totalMeat) ||
      !Number.isSafeInteger(availableMeat) ||
      additionalSurplusMeat > Number.MAX_SAFE_INTEGER - player.meat
    ) {
      throw new RangeError("Available buy order meat exceeds safe limits");
    }
    if (availableMeat < allocatedMeat) {
      throw new RangeError(
        `Player ${playerId} does not have enough surplus meat to fund the order`,
      );
    }
    player.meat += additionalSurplusMeat;
    player.surplusMeat = availableMeat - allocatedMeat;
    player.orders.set(itemId, {
      meat: allocatedMeat,
      price,
      lastModified: timestamp.toISOString(),
    });
    return releasedMeat;
  }

  public cancelBuyOrder(
    playerId: number,
    itemId: number,
    timestamp = new Date(),
  ): number {
    if (
      !Number.isSafeInteger(itemId) ||
      itemId <= 0 ||
      Number.isNaN(timestamp.getTime())
    ) {
      throw new RangeError("Invalid buy order cancellation");
    }
    const player = this.getPlayer(playerId);
    const order = player.orders.get(itemId);
    if (!order) {
      return 0;
    }
    if (
      !Number.isSafeInteger(order.meat) ||
      order.meat < 0 ||
      order.meat > player.meat ||
      order.meat > Number.MAX_SAFE_INTEGER - player.surplusMeat
    ) {
      throw new RangeError(
        `Cannot safely release order meat for player ${playerId}`,
      );
    }
    player.orders.delete(itemId);
    player.surplusMeat += order.meat;
    this.pendingAuditTransactions.push({
      type: "orderCancelled",
      playerId,
      itemId,
      timestamp: timestamp.toISOString(),
      meat: order.meat,
    });
    return order.meat;
  }

  public cancelAllBuyOrders(): number {
    let cancelledOrders = 0;
    for (const [playerId, player] of this.players) {
      for (const itemId of [...player.orders.keys()]) {
        if (this.cancelBuyOrder(playerId, itemId) > 0) {
          cancelledOrders++;
        }
      }
    }
    return cancelledOrders;
  }

  private recordAssetTransfer(
    type: "withdrawn" | "sent",
    playerId: number,
    meat: number,
    items: ReadonlyMap<number, number>,
    timestamp: Date,
  ): void {
    if (!Number.isSafeInteger(playerId) || playerId <= 0) {
      throw new RangeError(`Invalid player id: ${playerId}`);
    }
    if (!Number.isSafeInteger(meat) || meat < 0) {
      throw new RangeError(`Invalid ${type} meat: ${meat}`);
    }
    if (Number.isNaN(timestamp.getTime())) {
      throw new RangeError(`Invalid ${type} timestamp`);
    }

    const player = this.getPlayer(playerId);
    if (player.meat < meat) {
      throw new RangeError(
        `Player ${playerId} does not have enough stored meat`,
      );
    }
    const withdrawnItems: Record<string, number> = {};
    for (const [itemId, quantity] of items) {
      if (!Number.isSafeInteger(itemId) || itemId <= 0) {
        throw new RangeError(`Invalid item id: ${itemId}`);
      }
      if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw new RangeError(`Invalid ${type} quantity: ${quantity}`);
      }
      if ((player.items.get(itemId) ?? 0) < quantity) {
        throw new RangeError(
          `Player ${playerId} does not have enough item ${itemId}`,
        );
      }
      withdrawnItems[itemId] = quantity;
    }

    player.meat -= meat;
    for (const [itemId, quantity] of items) {
      const remaining = (player.items.get(itemId) ?? 0) - quantity;
      if (remaining > 0) {
        player.items.set(itemId, remaining);
      } else {
        player.items.delete(itemId);
      }
    }
    this.pendingAuditTransactions.push({
      type,
      playerId,
      timestamp: timestamp.toISOString(),
      meat,
      items: withdrawnItems,
    });
  }

  public peekChatRequest(command: ChatCommand): number | undefined {
    return this.queueFor(command)[0];
  }

  public completeChatRequest(command: ChatCommand, playerId: number): void {
    const queue = this.queueFor(command);
    if (queue[0] !== playerId) {
      throw new Error(
        `Unexpected ${command} queue entry for player ${playerId}`,
      );
    }
    queue.shift();
  }

  private currentBeacon(): number {
    return Date.now();
  }

  private queueFor(command: ChatCommand): number[] {
    switch (command) {
      case "help":
        return this.helpQueue;
      case "orders":
        return this.ordersQueue;
      case "withdraw":
        return this.withdrawQueue;
      case "balance":
        return this.balanceQueue;
      case "forcewithdraw":
        return this.forceWithdrawQueue;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeFinite(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function validateTrade(
  playerId: number,
  itemId: number,
  quantity: number,
  price: number,
  timestamp: Date,
): void {
  if (
    !Number.isSafeInteger(playerId) ||
    (playerId <= 0 && playerId !== PROMOTIONAL_ACCOUNT_ID)
  ) {
    throw new RangeError(`Invalid player id: ${playerId}`);
  }
  if (!Number.isSafeInteger(itemId) || itemId <= 0) {
    throw new RangeError(`Invalid item id: ${itemId}`);
  }
  if (!Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new RangeError(`Invalid trade quantity: ${quantity}`);
  }
  if (!Number.isSafeInteger(price) || price <= 0) {
    throw new RangeError(`Invalid trade price: ${price}`);
  }
  if (Number.isNaN(timestamp.getTime())) {
    throw new RangeError("Invalid trade timestamp");
  }
  if (!Number.isSafeInteger(quantity * price)) {
    throw new RangeError("Trade value exceeds the safe integer range");
  }
}

function parseTransactions(
  input: unknown,
  playerId: number,
): TradeTransaction[] {
  if (!Array.isArray(input)) {
    throw new TypeError(`Invalid transactions for player ${playerId}`);
  }

  return input.map((transaction, index) => {
    if (
      !isRecord(transaction) ||
      (transaction.type !== "bought" && transaction.type !== "sold") ||
      typeof transaction.itemId !== "number" ||
      !Number.isSafeInteger(transaction.itemId) ||
      transaction.itemId <= 0 ||
      typeof transaction.timestamp !== "string" ||
      Number.isNaN(Date.parse(transaction.timestamp)) ||
      typeof transaction.price !== "number" ||
      !Number.isSafeInteger(transaction.price) ||
      transaction.price <= 0 ||
      typeof transaction.quantity !== "number" ||
      !Number.isSafeInteger(transaction.quantity) ||
      transaction.quantity <= 0
    ) {
      throw new TypeError(
        `Invalid transaction ${index} for player ${playerId}`,
      );
    }

    if (transaction.type === "bought") {
      if (
        typeof transaction.remainingQuantity !== "number" ||
        !Number.isSafeInteger(transaction.remainingQuantity) ||
        transaction.remainingQuantity < 0 ||
        transaction.remainingQuantity > transaction.quantity
      ) {
        throw new TypeError(
          `Invalid remaining quantity in transaction ${index} for player ${playerId}`,
        );
      }
      return {
        type: "bought",
        itemId: transaction.itemId,
        timestamp: transaction.timestamp,
        price: transaction.price,
        quantity: transaction.quantity,
        remainingQuantity: transaction.remainingQuantity,
      };
    }

    const expectedMeat = transaction.quantity * transaction.price;
    if (
      !Number.isSafeInteger(expectedMeat) ||
      transaction.meat !== expectedMeat ||
      typeof transaction.remainingMeat !== "number" ||
      !Number.isSafeInteger(transaction.remainingMeat) ||
      transaction.remainingMeat < 0 ||
      transaction.remainingMeat > transaction.meat
    ) {
      throw new TypeError(
        `Invalid meat in transaction ${index} for player ${playerId}`,
      );
    }
    return {
      type: "sold",
      itemId: transaction.itemId,
      timestamp: transaction.timestamp,
      price: transaction.price,
      quantity: transaction.quantity,
      meat: transaction.meat,
      remainingMeat: transaction.remainingMeat,
    };
  });
}

function parseAuditTransactions(input: unknown): AuditTransaction[] {
  if (input === undefined) {
    return [];
  }
  if (!Array.isArray(input)) {
    throw new TypeError("Invalid pending audit transaction list");
  }

  return input.map((transaction, index) => {
    if (
      !isRecord(transaction) ||
      typeof transaction.timestamp !== "string" ||
      Number.isNaN(Date.parse(transaction.timestamp))
    ) {
      throw new TypeError(`Invalid audit transaction ${index}`);
    }

    if (transaction.type === "trade") {
      if (
        typeof transaction.sellerId !== "number" ||
        !Number.isSafeInteger(transaction.sellerId) ||
        transaction.sellerId <= 0 ||
        typeof transaction.buyerId !== "number" ||
        !Number.isSafeInteger(transaction.buyerId) ||
        (transaction.buyerId <= 0 &&
          transaction.buyerId !== PROMOTIONAL_ACCOUNT_ID) ||
        transaction.sellerId === transaction.buyerId ||
        typeof transaction.itemId !== "number" ||
        !Number.isSafeInteger(transaction.itemId) ||
        transaction.itemId <= 0 ||
        typeof transaction.price !== "number" ||
        !Number.isSafeInteger(transaction.price) ||
        transaction.price <= 0 ||
        typeof transaction.quantity !== "number" ||
        !Number.isSafeInteger(transaction.quantity) ||
        transaction.quantity <= 0 ||
        !Number.isSafeInteger(transaction.price * transaction.quantity)
      ) {
        throw new TypeError(`Invalid trade audit transaction ${index}`);
      }
      return {
        type: "trade",
        sellerId: transaction.sellerId,
        buyerId: transaction.buyerId,
        itemId: transaction.itemId,
        timestamp: transaction.timestamp,
        price: transaction.price,
        quantity: transaction.quantity,
      };
    }

    if (
      typeof transaction.playerId !== "number" ||
      !Number.isSafeInteger(transaction.playerId) ||
      (transaction.playerId <= 0 &&
        transaction.playerId !== PROMOTIONAL_ACCOUNT_ID)
    ) {
      throw new TypeError(`Invalid audit transaction ${index}`);
    }

    if (transaction.type === "orderCancelled") {
      if (
        typeof transaction.itemId !== "number" ||
        !Number.isSafeInteger(transaction.itemId) ||
        transaction.itemId <= 0 ||
        typeof transaction.meat !== "number" ||
        !Number.isSafeInteger(transaction.meat) ||
        transaction.meat < 0
      ) {
        throw new TypeError(
          `Invalid order cancellation audit transaction ${index}`,
        );
      }
      return {
        type: "orderCancelled",
        playerId: transaction.playerId,
        itemId: transaction.itemId,
        timestamp: transaction.timestamp,
        meat: transaction.meat,
      };
    }

    if (transaction.type === "bought" || transaction.type === "sold") {
      if (
        typeof transaction.itemId !== "number" ||
        !Number.isSafeInteger(transaction.itemId) ||
        transaction.itemId <= 0 ||
        typeof transaction.price !== "number" ||
        !Number.isSafeInteger(transaction.price) ||
        transaction.price <= 0 ||
        typeof transaction.quantity !== "number" ||
        !Number.isSafeInteger(transaction.quantity) ||
        transaction.quantity <= 0
      ) {
        throw new TypeError(`Invalid trade audit transaction ${index}`);
      }

      if (transaction.type === "bought") {
        return {
          type: "bought",
          playerId: transaction.playerId,
          itemId: transaction.itemId,
          timestamp: transaction.timestamp,
          price: transaction.price,
          quantity: transaction.quantity,
        };
      }

      const meat = transaction.quantity * transaction.price;
      if (!Number.isSafeInteger(meat) || transaction.meat !== meat) {
        throw new TypeError(`Invalid sale audit transaction ${index}`);
      }
      return {
        type: "sold",
        playerId: transaction.playerId,
        itemId: transaction.itemId,
        timestamp: transaction.timestamp,
        price: transaction.price,
        quantity: transaction.quantity,
        meat,
      };
    }

    if (
      (transaction.type === "withdrawn" ||
        transaction.type === "sent" ||
        transaction.type === "surplus" ||
        transaction.type === "unallocated") &&
      Number.isSafeInteger(transaction.meat) &&
      (transaction.meat as number) >= 0 &&
      isRecord(transaction.items)
    ) {
      const items: Record<string, number> = {};
      for (const [itemIdText, quantity] of Object.entries(transaction.items)) {
        const itemId = parseId(itemIdText, "item");
        if (
          typeof quantity !== "number" ||
          !Number.isSafeInteger(quantity) ||
          quantity <= 0
        ) {
          throw new TypeError(`Invalid asset audit item ${itemId}`);
        }
        items[itemIdText] = quantity;
      }
      return {
        type: transaction.type,
        playerId: transaction.playerId,
        timestamp: transaction.timestamp,
        meat: transaction.meat as number,
        items,
      };
    }

    throw new TypeError(`Invalid audit transaction ${index}`);
  });
}

function parseId(value: string, kind: string): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new TypeError(`Invalid ${kind} id in state file: ${value}`);
  }
  return id;
}

import { createServer as createHttpsServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { readFile } from "node:fs/promises";
import type { Server as NetServer } from "node:net";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ItemUse, type Item } from "data-of-loathing";
import { gameData } from "kol.js";
import { config } from "./config.js";
import { log } from "./logger.js";
import { formatItemName } from "./tasks/shared/itemUtils.js";
import type { TraderState } from "./state.js";

const ITEM_IMAGE_BASE_URL = "https://images.kingdomofloathing.com/itemimages/";
const EQUIPMENT_USES = [
  "hat",
  "weapon",
  "sixgun",
  "offhand",
  "shirt",
  "pants",
  "accessory",
  "container",
  "familiar",
  "sticker",
  "bootspur",
  "bootskin",
];
const getItemType = (item: Item): string => {
  if (item.consumable) {
    let itemType: string;
    if (item.consumable.stomach > 0) {
      itemType = "Food";
    } else if (item.consumable.liver > 0) {
      itemType = "Booze";
    } else if (item.consumable.spleen > 0) {
      itemType = "Spleen item";
    } else {
      itemType = "Miscellaneous Consumable";
    }
    if (item.consumable.levelRequirement > 1) {
      itemType += `, level ${item.consumable.levelRequirement.toLocaleString()} required`;
    } else {
      itemType += ", no level requirement";
    }
    return itemType;
  }
  const equipmentUse = item.uses.find((itemUse) =>
    EQUIPMENT_USES.includes(itemUse),
  );
  if (item.equipment || equipmentUse) {
    const equipmentType = item.equipment?.type;
    const parts: string[] = [];
    if (equipmentUse === "weapon" || equipmentUse === "sixgun") {
      const hands = item.equipment?.hands;
      const weaponKind =
        equipmentUse === "sixgun"
          ? "ranged weapon"
          : (item.equipment?.moxRequirement ?? 0) > 0
            ? "ranged weapon"
            : item.equipment &&
                (item.equipment.musRequirement > 0 ||
                  item.equipment.mysRequirement > 0)
              ? "melee weapon"
              : "weapon";
      parts.push(`${hands ? `${hands}-handed ` : ""}${weaponKind}`);
    } else {
      const typeByUse: Record<string, string> = {
        hat: "Hat",
        offhand: "Off-hand item",
        shirt: "Shirt",
        pants: "Pants",
        accessory: "Accessory",
        container: "Back item",
        familiar: "Familiar equipment",
        sticker: "Sticker",
        bootspur: "Bootspur",
        bootskin: "Bootskin",
      };
      const type =
        equipmentUse && typeByUse[equipmentUse]
          ? typeByUse[equipmentUse]
          : (equipmentType?.replace(/\b\w/g, (letter) =>
              letter.toUpperCase(),
            ) ?? "Equipment");
      parts.push(type);
    }
    if (item.equipment && item.equipment.power > 0) {
      parts.push(`${item.equipment.power.toLocaleString()} power`);
    }
    const requirements = item.equipment
      ? [
          { stat: "Muscle", value: item.equipment.musRequirement },
          { stat: "Mysticality", value: item.equipment.mysRequirement },
          { stat: "Moxie", value: item.equipment.moxRequirement },
        ].filter(({ value }) => value > 0)
      : [];
    const description = parts.join(", ");
    const requirementsText = requirements
      .map(({ value, stat }) => `${value.toLocaleString()} ${stat} required`)
      .join(", ");
    return `${description}${requirementsText ? `, ${requirementsText}` : ""}`;
  }
  if (item.gift) {
    return "Gift Item";
  }
  if (item.uses.includes(ItemUse.Multiple)) {
    return "Usable Item, no level requirement";
  }
  const use = item.uses.find((itemUse) =>
    [
      "potion",
      "usable",
      "fancy",
      "paste",
      "package",
      "combat",
      "combat reusable",
    ].includes(itemUse),
  );
  if (use === "combat" || use === "combat reusable") {
    return "Combat Item";
  }
  if (use === "usable") {
    return "Usable Item, no level requirement";
  }
  if (use === "potion") {
    return "Potion";
  }
  if (use === "paste") {
    return "Miscellaneous Consumable";
  }
  return use
    ? `${use.replace(/\b\w/g, (letter) => letter.toUpperCase())}.`
    : "Miscellaneous";
};

type CachedOrder = {
  price: number;
  quantity: number;
};

type CachedItemOrders = {
  itemId: number;
  itemName: string;
  itemType: string;
  imageUrl: string | null;
  totalQuantity: number;
  topPrice: number;
  orders: CachedOrder[];
};

type OrderSnapshot = {
  updatedAt: string;
  orderCount: number;
  itemCount: number;
  pricePointCount: number;
  items: CachedItemOrders[];
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, (character) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character]!;
  });

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="theme-color" content="#0000ff">
    <title>TraderJS · Live orders</title>
    <style>
      html { overflow-x: hidden; }
      :root {
        color-scheme: light;
        --bg: #ffffff;
        --panel: #ffffff;
        --line: #999999;
        --text: #000000;
        --muted: #333333;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        height: 100vh;
        height: 100dvh;
        overflow: hidden;
        color: var(--text);
        background: var(--bg);
        font: 14px/1.35 Arial, Helvetica, sans-serif;
      }
      .shell { display: flex; flex-direction: column; width: 60%; height: calc(90vh - 48px); height: calc(90dvh - 48px); margin: 5vh auto 48px; padding: 0 16px; overflow: hidden; border: 1px solid #0000ff; }
      header {
        position: relative;
        display: flex;
        flex: 0 0 auto;
        justify-content: center;
        align-items: center;
        min-height: 26px;
        width: auto;
        margin: 0 -16px 24px;
        padding: 3px 42px;
        color: #ffffff;
        background: #0000ff;
        text-align: center;
      }
      header .eyebrow { display: none; }
      h1 { margin: 0; font-size: 16px; line-height: 1.2; font-weight: 700; }
      .intro { display: none; }
      .live { position: absolute; right: 12px; display: inline-flex; align-items: center; gap: 7px; max-width: 42%; color: #ffffff; font-size: 11px; white-space: nowrap; }
      .dot { width: 8px; height: 8px; flex: 0 0 8px; border-radius: 50%; background: #888888; }
      .dot.is-live { background: #35d34a; animation: pulse 1.6s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity: 0.45; box-shadow: 0 0 0 3px rgb(53 211 74 / 25%); } }
      @media (prefers-reduced-motion: reduce) { .dot.is-live { animation: none; } }
      .toolbar, .order { background: var(--panel); }
      .toolbar { display: flex; flex: 0 0 auto; flex-direction: column; align-items: center; gap: 7px; padding: 8px 6px; text-align: center; }
      .search-row { display: flex; flex-wrap: nowrap; justify-content: center; align-items: center; gap: 5px; width: 100%; }
      .search-label { flex: 0 0 auto; font-size: 16px; white-space: nowrap; }
      .search { flex: 0 1 250px; width: 250px; min-width: 0; max-width: calc(100% - 82px); border: 1px solid #777777; border-radius: 0; padding: 2px 4px; color: var(--text); background: #fff; font: 13px Arial, Helvetica, sans-serif; outline: none; }
      .search:focus { border-color: #000000; }
      .list { display: flex; flex-direction: column; gap: 0; padding-top: 10px; }
      .shell > .list { flex: 1 1 auto; min-height: 0; padding-right: 12px; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; scrollbar-color: #c4c4c4 transparent; scrollbar-gutter: stable; scrollbar-width: thin; }
      .shell > .list::-webkit-scrollbar { width: 8px; }
      .shell > .list::-webkit-scrollbar-track { background: transparent; }
      .shell > .list::-webkit-scrollbar-thumb { border: 2px solid transparent; border-radius: 8px; background: #c4c4c4; background-clip: padding-box; }
      .shell > .list::-webkit-scrollbar-thumb:hover { background-color: #999999; }
      .grid-header, .item-heading, .price-point { display: flex; align-items: center; gap: 16px; }
      .grid-header { justify-content: center; flex-wrap: wrap; gap: 4px; padding: 0; color: #000000; font-size: 13px; font-weight: 400; }
      .grid-header button { border: 0; padding: 0; color: #000000; background: none; font: inherit; font-size: 13px; text-align: left; text-decoration: underline; cursor: pointer; }
      .grid-header button:hover, .grid-header button:focus-visible { color: #000000; }
      .grid-header button::before { content: "["; }
      .grid-header button::after { content: "]"; }
      .grid-header button[aria-sort="ascending"]::after { content: " ▲]"; font-size: 9px; text-decoration: none; }
      .grid-header button[aria-sort="descending"]::after { content: " ▼]"; font-size: 9px; text-decoration: none; }
      .item-cell { flex: 1 1 0; min-width: 0; }
      .order { border: 0; border-radius: 0; overflow: visible; box-shadow: none; }
      .item-heading { justify-content: space-between; min-height: 36px; padding: 3px 4px; border-top: 2px solid #000000; border-bottom: 2px solid #000000; }
      .item-image { width: 30px; height: 30px; flex: 0 0 30px; object-fit: contain; }
      .item-cell { display: flex; align-items: center; gap: 10px; }
      .item-cell .item-name { flex: 0 1 auto; }
      .item-name { overflow: hidden; color: #000000; font-weight: 700; font-size: 15px; text-decoration: underline; text-overflow: ellipsis; white-space: nowrap; }
      .item-name:visited { color: #000000; }
      .item-type { flex: 0 0 55%; color: var(--text); text-align: right; font-size: 13px; }
      .price-points { display: grid; width: 95%; gap: 0; margin: 0 auto; padding-bottom: 30px; }
      .offer-header, .price-point { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 3fr); gap: 0; align-items: center; }
      .offer-header { padding: 3px 0; border-bottom: 1px solid #999999; font-size: 11px; font-weight: 700; text-decoration: underline; }
      .offer-header > span:first-child, .point-quantity { text-align: right; padding-right: 1em; }
      .offer-header > span:last-child { text-align: right; }
      .point-price { text-align: right; }
      .price-point { padding: 4px 0; border-bottom: 1px solid #aaaaaa; font-size: 13px; }
      .point-quantity { font-variant-numeric: tabular-nums; }
      .point-price { color: var(--text); font-variant-numeric: tabular-nums; }
      .empty { border: 0; color: var(--muted); padding: 30px 12px; text-align: center; }
      @media (max-width: 650px) {
        .shell { width: 100%; height: 100vh; height: 100dvh; margin: 0 auto; padding: 0 10px; }
        header { margin: 0 -10px 18px; padding-inline: 46px; }
        .live { right: 12px; }
        .grid-header, .item-heading { gap: 10px; }
        .item-cell { gap: 7px; }
        .price-points { width: 95%; }
      }
      @media (max-width: 430px) {
        .grid-header, .item-heading { gap: 6px; }
        .item-name { font-size: 13px; }
        .item-type { flex-basis: 55%; font-size: 11px; }
        .price-points { width: 98%; }
        .offer-header, .price-point { font-size: 11px; }
      }
    </style>
  </head>
  <body>
    <main class="shell">
      <header>
        <div>
          <div class="eyebrow">Live buy orders</div>
          <h1>${escapeHtml(config.KOL_USER)}'s Live Buy Orders</h1>
        </div>
        <div class="live" aria-live="polite">
          <span class="dot" id="status-dot" aria-hidden="true"></span>
          <span id="updated">Loading orders…</span>
        </div>
      </header>
      <section class="toolbar" aria-label="Order controls">
        <div class="search-row">
          <label class="search-label" for="search">Search for :</label>
          <input class="search" id="search" type="search" aria-label="Search items">
        </div>
        <div class="grid-header" aria-label="Sort items">
          <button data-sort="name" aria-sort="ascending">Item name</button>
          <button data-sort="quantity" aria-sort="none">Total requested</button>
          <button data-sort="price" aria-sort="none">Best price</button>
        </div>
      </section>
      <section class="list" aria-label="Live buy orders">
        <div class="list" id="orders" aria-live="polite"></div>
      </section>
    </main>
    <script>
      const number = new Intl.NumberFormat();
      const list = document.querySelector("#orders");
      const listViewport = document.querySelector(".shell > .list");
      const search = document.querySelector("#search");
      const sortHeaders = [...document.querySelectorAll("[data-sort]")];
      let items = [];
      let sortKey = "name";
      let descending = false;

      function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const visible = items.filter((item) =>
          item.itemName.toLocaleLowerCase().includes(query) ||
          String(item.itemId).includes(query)
        );
        visible.sort((a, b) => {
          let comparison = 0;
          if (sortKey === "name") {
            comparison = a.itemName.localeCompare(b.itemName, undefined, {
              sensitivity: "base",
              numeric: true,
            });
          } else if (sortKey === "quantity") {
            comparison = a.totalQuantity - b.totalQuantity;
          } else if (sortKey === "price") {
            comparison = a.topPrice - b.topPrice;
          }
          return descending ? -comparison : comparison;
        });
        list.replaceChildren();
        if (!visible.length) {
          const empty = document.createElement("div");
          empty.className = "empty";
          empty.textContent = items.length ? "No items match your search." : "There are no active buy orders right now.";
          list.append(empty);
          return;
        }
        for (const item of visible) {
          const card = document.createElement("article");
          card.className = "order";
          const headline = document.createElement("div");
          headline.className = "item-heading";
          const itemCell = document.createElement("div");
          itemCell.className = "item-cell";
          if (item.imageUrl) {
            const image = document.createElement("img");
            image.className = "item-image";
            image.src = item.imageUrl;
            image.alt = "";
            image.loading = "lazy";
            image.onerror = () => image.remove();
            itemCell.append(image);
          } else {
            const spacer = document.createElement("span");
            itemCell.append(spacer);
          }
          const title = document.createElement("a");
          title.className = "item-name";
          title.textContent = item.itemName;
          title.href = "https://wiki.kingdomofloathing.com/Item:" + item.itemId;
          title.target = "_blank";
          title.rel = "noopener noreferrer";
          itemCell.append(title);
          const itemType = document.createElement("span");
          itemType.className = "item-type";
          itemType.textContent = item.itemType;
          headline.append(itemCell, itemType);
          card.append(headline);
          const points = document.createElement("div");
          points.className = "price-points";
          const offersHeader = document.createElement("div");
          offersHeader.className = "offer-header";
          const quantityHeader = document.createElement("span");
          quantityHeader.textContent = "Quantity";
          const priceHeader = document.createElement("span");
          priceHeader.textContent = "Price";
          offersHeader.append(quantityHeader, priceHeader);
          points.append(offersHeader);
          for (const order of item.orders) {
            const row = document.createElement("div");
            row.className = "price-point";
            const pointPrice = document.createElement("span");
            pointPrice.className = "point-price";
            pointPrice.textContent = number.format(order.price) + " meat";
            const pointQuantity = document.createElement("span");
            pointQuantity.className = "point-quantity";
            pointQuantity.textContent = number.format(order.quantity);
            row.append(pointQuantity, pointPrice);
            points.append(row);
          }
          card.append(points);
          list.append(card);
        }
      }

      async function refresh() {
        try {
          const response = await fetch("/api/orders", { cache: "no-store" });
          if (!response.ok) throw new Error("Request failed: " + response.status);
          const snapshot = await response.json();
          items = snapshot.items;
          document.querySelector("#updated").textContent = "Last refreshed " + new Date(snapshot.updatedAt).toLocaleTimeString();
          document.querySelector("#status-dot").classList.add("is-live");
          render();
        } catch (error) {
          document.querySelector("#updated").textContent = "Could not load orders";
          document.querySelector("#status-dot").classList.remove("is-live");
          console.error(error);
        }
      }

      search.addEventListener("input", () => {
        render();
        listViewport.scrollTop = 0;
      });
      sortHeaders.forEach((header) => {
        header.addEventListener("click", () => {
          if (sortKey === header.dataset.sort) {
            descending = !descending;
          } else {
            sortKey = header.dataset.sort;
            descending = sortKey !== "name";
          }
          sortHeaders.forEach((sortHeader) => {
            sortHeader.setAttribute(
              "aria-sort",
              sortHeader.dataset.sort === sortKey
                ? descending
                  ? "descending"
                  : "ascending"
                : "none",
            );
          });
          render();
          listViewport.scrollTop = 0;
        });
      });
      refresh();
      setInterval(refresh, 15000);
    </script>
  </body>
</html>`;

export async function startOrderWebServer(state: TraderState): Promise<{
  httpPort: number;
  httpsPort: number | undefined;
  refresh: () => Promise<void>;
  reloadCertificates: () => Promise<void>;
  close: () => Promise<void>;
}> {
  const itemCache = new Map<
    number,
    { name: string; itemType: string; imageUrl: string | null }
  >();
  let orderSignature = "";
  let cachedItems: CachedItemOrders[] = [];
  let cachedOrderCount = 0;
  let cachedPricePointCount = 0;
  let cachedSnapshot = "";

  const refresh = async (): Promise<void> => {
    const activeOrders = [...state.players.entries()].flatMap(([, player]) =>
      [...player.orders.entries()]
        .filter(([, order]) => order.meat > 0 && order.price > 0)
        .map(([itemId, order]) => ({
          itemId,
          price: order.price,
          quantity: Math.floor(order.meat / order.price),
          signature: `${itemId}:${order.price}:${order.meat}`,
        })),
    );
    const nextSignature = JSON.stringify(
      activeOrders.map(({ signature }) => signature).sort(),
    );
    if (nextSignature !== orderSignature) {
      const itemIds = [...new Set(activeOrders.map((order) => order.itemId))];
      await Promise.all(
        itemIds.map(async (itemId) => {
          if (itemCache.has(itemId)) {
            return;
          }
          const item = await gameData.findItemWithDetailById(itemId);
          itemCache.set(
            itemId,
            item
              ? {
                  name: formatItemName(item.name),
                  itemType: getItemType(item),
                  imageUrl: `${ITEM_IMAGE_BASE_URL}${encodeURIComponent(item.image)}`,
                }
              : {
                  name: `Item #${itemId}`,
                  itemType: "Miscellaneous",
                  imageUrl: null,
                },
          );
        }),
      );
      const grouped = new Map<number, CachedOrder[]>();
      for (const order of activeOrders) {
        let itemOrders = grouped.get(order.itemId);
        if (!itemOrders) {
          itemOrders = [];
          grouped.set(order.itemId, itemOrders);
        }
        itemOrders.push({ price: order.price, quantity: order.quantity });
      }
      cachedOrderCount = activeOrders.length;
      cachedItems = [...grouped.entries()]
        .map(([itemId, orders]) => {
          orders.sort((a, b) => b.price - a.price);
          const firstOrder = orders[0];
          if (!firstOrder) {
            throw new Error(`Item ${itemId} has no active orders`);
          }
          const topPrice = firstOrder.price;
          const totalQuantity = orders.reduce(
            (total, order) => total + order.quantity,
            0,
          );
          return {
            itemId,
            itemName: itemCache.get(itemId)?.name ?? `Item #${itemId}`,
            itemType: itemCache.get(itemId)?.itemType ?? "Miscellaneous",
            imageUrl: itemCache.get(itemId)?.imageUrl ?? null,
            totalQuantity,
            topPrice,
            orders,
          };
        })
        .sort(
          (a, b) =>
            a.itemName.localeCompare(b.itemName, undefined, {
              sensitivity: "base",
            }) || a.itemId - b.itemId,
        );
      cachedPricePointCount = cachedItems.reduce(
        (total, item) =>
          total + new Set(item.orders.map((order) => order.price)).size,
        0,
      );
      orderSignature = nextSignature;
    }

    const snapshot: OrderSnapshot = {
      updatedAt: new Date().toISOString(),
      orderCount: cachedOrderCount,
      itemCount: cachedItems.length,
      pricePointCount: cachedPricePointCount,
      items: cachedItems,
    };
    cachedSnapshot = JSON.stringify(snapshot);
  };

  await refresh();
  const domain = config.DOMAIN.trim().toLowerCase();
  if (
    domain &&
    !/^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?))*$/.test(
      domain,
    )
  ) {
    throw new RangeError(`Invalid DOMAIN value: ${config.DOMAIN}`);
  }
  const certificateDirectory = join("/etc/letsencrypt/live", domain);
  const readCertificates = async () => {
    if (!domain) {
      throw new Error("Set DOMAIN in .env before loading HTTPS certificates");
    }
    const [cert, key] = await Promise.all([
      readFile(join(certificateDirectory, "fullchain.pem")),
      readFile(join(certificateDirectory, "privkey.pem")),
    ]);
    return { cert, key };
  };
  const listen = (server: NetServer, port: number): Promise<void> =>
    new Promise((resolve, reject) => {
      const onError = (error: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port);
    });

  let httpsServer: ReturnType<typeof createHttpsServer> | undefined;
  let reloadCertificates: () => Promise<void>;

  const handleRequest = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    if (request.url === "/internal/reload-certificates") {
      const remoteAddress = request.socket.remoteAddress;
      if (
        remoteAddress !== "127.0.0.1" &&
        remoteAddress !== "::1" &&
        remoteAddress !== "::ffff:127.0.0.1"
      ) {
        response.writeHead(404).end();
        return;
      }
      if (request.method !== "POST") {
        response.writeHead(405, { Allow: "POST" }).end("Method not allowed");
        return;
      }
      try {
        await reloadCertificates();
        response.writeHead(204).end();
      } catch (error) {
        log.error("Reloading HTTPS certificates failed", error);
        response.writeHead(500).end("Certificate reload failed");
      }
      return;
    }
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET" }).end("Method not allowed");
      return;
    }
    const challengePath = request.url?.split("?", 1)[0];
    const challengeMatch = challengePath?.match(
      /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]+)$/,
    );
    if (challengeMatch) {
      try {
        const challenge = await readFile(
          join(
            process.cwd(),
            ".well-known",
            "acme-challenge",
            challengeMatch[1]!,
          ),
        );
        response.writeHead(200, {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
        });
        response.end(challenge);
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "ENOENT" ||
            error.code === "ENOTDIR" ||
            error.code === "EISDIR")
        ) {
          response.writeHead(404, {
            "Content-Type": "text/plain; charset=utf-8",
          });
          response.end("Not found");
          return;
        }
        log.error("Failed to read ACME challenge file", error);
        response.writeHead(500, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        response.end("Internal server error");
      }
      return;
    }
    if (request.url === "/" || request.url === "/index.html") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(page);
      return;
    }
    if (request.url === "/api/orders") {
      response.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      response.end(cachedSnapshot);
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  };
  reloadCertificates = async (): Promise<void> => {
    const certificates = await readCertificates();
    if (httpsServer) {
      httpsServer.setSecureContext(certificates);
      log.info(`HTTPS certificates reloaded for ${domain}`);
      return;
    }
    const nextHttpsServer = createHttpsServer(certificates, handleRequest);
    await listen(nextHttpsServer, 443);
    httpsServer = nextHttpsServer;
    log.info(`HTTPS webserver listening on https://localhost:443 for ${domain}`);
  };
  const httpServer = createHttpServer(handleRequest);

  await listen(httpServer, 80);
  if (domain) {
    try {
      await reloadCertificates();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        log.info(
          `No certificate found for ${domain}; HTTPS will start after Certbot installs one.`,
        );
      } else {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((closeError) =>
            closeError ? reject(closeError) : resolve(),
          );
        });
        throw error;
      }
    }
  } else {
    log.info("DOMAIN is not set; serving HTTP only.");
  }

  return {
    httpPort: 80,
    get httpsPort() {
      return httpsServer ? 443 : undefined;
    },
    refresh,
    reloadCertificates,
    close: async () => {
      const closeServer = (server: NetServer | undefined): Promise<void> =>
        !server || !server.listening
          ? Promise.resolve()
          : new Promise((resolve, reject) => {
              server.close((error) => (error ? reject(error) : resolve()));
            });
      await Promise.all([closeServer(httpsServer), closeServer(httpServer)]);
    },
  };
}

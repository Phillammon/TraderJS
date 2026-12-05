import { gameData } from "kol.js";
import { Item } from "data-of-loathing";
import { decodeHTML } from "entities";

let allItems: Promise<Item[]> | undefined;

export function formatItemName(name: string): string {
  return decodeHTML(name);
}

export function normalizeItemName(name: string): string {
  return formatItemName(name)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

export async function findItemByName(name: string): Promise<Item | null> {
  const trimmedName = name.trim();
  if (!trimmedName) {
    return null;
  }

  const decodedName = formatItemName(trimmedName);
  const exactMatch = await gameData.findItemByName(decodedName);
  if (exactMatch) {
    return exactMatch;
  }

  const candidates = await gameData.query.find(Item, {
    name: { $like: decodedName },
  });
  const normalizedName = normalizeItemName(trimmedName);
  const candidateMatch = candidates.find(
    (item) => normalizeItemName(item.name) === normalizedName,
  );
  if (candidateMatch) {
    return candidateMatch;
  }

  allItems ??= gameData.query.find(Item, {});
  const items = await allItems;
  return (
    items.find((item) => normalizeItemName(item.name) === normalizedName) ??
    null
  );
}

export async function getItemName(itemId: number): Promise<string> {
  const item = await gameData.findItemById(itemId);
  return item ? formatItemName(item.name) : `Item #${itemId}`;
}

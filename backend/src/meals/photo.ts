/**
 * Meal photos. A vision model names each item, estimates its grams, and picks the matching food from the
 * FAO/INFOODS West Africa table where one exists. Code then works out calories as grams × kcal per 100 g,
 * so the same plate gives the same number. Items the table doesn't have (most soups, stews and swallows)
 * keep the model's own estimate and are labelled as estimates.
 *
 * Gemma 4 31B on NVIDIA first (10/10 on our Nigerian dishes); if it fails or is slow, Llama 4 Maverick on Bedrock.
 */
import { ConverseCommand, type BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import type { Photo } from "../assistant/attachments.js";
import table from "./foodTable.json" with { type: "json" };

export const MEAL_MODEL_ID = "google/gemma-4-31b-it";
export const FALLBACK_MODEL_ID = "us.meta.llama4-maverick-17b-instruct-v1:0";
const URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const PRIMARY_TIMEOUT_MS = 45_000; // NVIDIA's free tier sometimes takes 80 s; switch to the fallback instead

export interface FoodRow { code: string; name: string; kcal_per_100g: number }
export const FOODS: FoodRow[] = (table as { foods: FoodRow[] }).foods;
export const FOOD_TABLE_SOURCE = (table as { source: string }).source;
const BY_CODE = new Map(FOODS.map((f) => [f.code, f]));

const PROMPT =
  "Identify each food on this plate. For each item estimate the cooked weight in grams that is actually on the plate. " +
  "Then, if the item is exactly one of the foods in the table below, in that form (boiled, fried, grilled, raw...), give its code. " +
  "Most Nigerian soups, stews and swallows (egusi, ogbono, efo riro, okra soup, pepper soup, eba, amala, pounded yam, semo), " +
  "jollof or fried rice, moi moi, akara, suya and meat pies are NOT in the table: give code null for those, and for anything else not listed. " +
  "Never pick a different food or form just to get a code (e.g. eba is not dry gari). Always also give your own kcal estimate.\n" +
  'Reply with ONLY JSON: {"items":[{"name":str,"portion":str,"grams":number,"code":str|null,"estimated_kcal":number}]}\n\n' +
  "Table (code|food, per 100 g edible portion):\n" + FOODS.map((f) => `${f.code}|${f.name}`).join("\n");

export interface MealItem {
  name: string;
  portion: string;
  grams?: number;
  kcal: number;
  /** "table" = grams × the FAO table value; "estimate" = the vision model's own estimate. */
  basis: "table" | "estimate";
  /** The table food used, when basis is "table". */
  table_food?: string;
}

export interface MealEstimate {
  items: MealItem[];
  total_kcal: number;
  /** How many items came from the food table. */
  from_table: number;
  model: "gemma" | "maverick";
}

export type MealAnalyzer = (photo: Photo) => Promise<MealEstimate>;

export class MealPhotoError extends Error {}

type Ask = (photo: Photo) => Promise<string>;

function gemma(apiKey: string, model: string, fetchFn: typeof fetch): Ask {
  return async (photo) => {
    const res = await fetchFn(URL, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 3000, temperature: 0.2,
        messages: [{ role: "user", content: [
          { type: "text", text: PROMPT },
          { type: "image_url", image_url: { url: `data:${photo.mime};base64,${Buffer.from(photo.bytes).toString("base64")}` } },
        ] }],
      }),
      signal: AbortSignal.timeout(PRIMARY_TIMEOUT_MS),
    }).catch((err: unknown) => {
      throw new MealPhotoError(err instanceof Error && err.name === "TimeoutError" ? "the food photo service timed out" : "couldn't reach the food photo service");
    });
    if (!res.ok) throw new MealPhotoError(`the food photo service returned ${res.status}`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return body.choices?.[0]?.message?.content ?? "";
  };
}

function maverick(client: Pick<BedrockRuntimeClient, "send">): Ask {
  return async (photo) => {
    const format = photo.mime === "image/png" ? "png" : photo.mime === "image/webp" ? "webp" : "jpeg";
    const r = await client.send(new ConverseCommand({
      modelId: FALLBACK_MODEL_ID,
      messages: [{ role: "user", content: [{ text: PROMPT }, { image: { format, source: { bytes: photo.bytes } } }] }],
      inferenceConfig: { maxTokens: 3000, temperature: 0.2 },
    }));
    return (r.output?.message?.content ?? []).map((c) => c.text ?? "").join("");
  };
}

/** Gemma first; on any failure, the Bedrock fallback if configured. */
export function mealAnalyzer(opts: { nvidiaKey?: string; model?: string; bedrock?: Pick<BedrockRuntimeClient, "send">; fetchFn?: typeof fetch; log?: (m: string, x?: Record<string, unknown>) => void }): MealAnalyzer | undefined {
  const primary = opts.nvidiaKey ? gemma(opts.nvidiaKey, opts.model ?? MEAL_MODEL_ID, opts.fetchFn ?? fetch) : undefined;
  const fallback = opts.bedrock ? maverick(opts.bedrock) : undefined;
  if (!primary && !fallback) return undefined;
  return async (photo) => {
    if (primary) {
      try {
        return { ...parseMealEstimate(await primary(photo)), model: "gemma" };
      } catch (err) {
        if (!fallback) throw err;
        opts.log?.("meal photo fallback", { severity: "WARNING", reason: err instanceof Error ? err.message : String(err) });
      }
    }
    try {
      return { ...parseMealEstimate(await fallback!(photo)), model: "maverick" };
    } catch (err) {
      if (err instanceof MealPhotoError) throw err;
      throw new MealPhotoError("the food photo service failed");
    }
  };
}

/** Works out each item's calories: from the table when the model gave a valid code and grams, else its estimate. */
export function parseMealEstimate(text: string): Omit<MealEstimate, "model"> {
  const s = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const json = s.slice(s.indexOf("{"), s.lastIndexOf("}") + 1);
  let j: { items?: { name?: unknown; portion?: unknown; grams?: unknown; code?: unknown; estimated_kcal?: unknown }[] };
  try { j = JSON.parse(json); } catch { throw new MealPhotoError("the food photo service gave an unreadable answer"); }
  const items: MealItem[] = [];
  for (const i of j.items ?? []) {
    if (typeof i.name !== "string" || !i.name.trim()) continue;
    const grams = Number(i.grams);
    const est = Number(i.estimated_kcal);
    const food = typeof i.code === "string" ? BY_CODE.get(i.code.trim()) : undefined;
    const base = { name: i.name.trim(), portion: String(i.portion ?? "").trim(), ...(Number.isFinite(grams) && grams > 0 ? { grams: Math.round(grams) } : {}) };
    if (food && Number.isFinite(grams) && grams > 0 && grams <= 3000) {
      items.push({ ...base, kcal: Math.round((grams * food.kcal_per_100g) / 100), basis: "table", table_food: food.name });
    } else if (Number.isFinite(est) && est >= 0) {
      items.push({ ...base, kcal: Math.round(est), basis: "estimate" });
    }
  }
  if (!items.length) throw new MealPhotoError("no food was recognised in the photo");
  return { items, total_kcal: items.reduce((a, i) => a + i.kcal, 0), from_table: items.filter((i) => i.basis === "table").length };
}

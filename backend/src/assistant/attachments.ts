/**
 * Photos and PDFs attached to a typed chat message.
 * Photos go to the chat model as images (and to Gemma via analyze_meal_photo when they show food).
 * PDFs are turned into text here, so the chat model doesn't need PDF support.
 */
import type { ContentBlock, ImageFormat } from "@aws-sdk/client-bedrock-runtime";
import { extractText, getDocumentProxy } from "unpdf";
import { z } from "zod";

export const MAX_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_PDF_CHARS = 40_000;

const base64 = z.string().min(1).regex(/^[A-Za-z0-9+/]+={0,2}$/, "expected base64");

export const AttachmentInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), mime: z.enum(["image/jpeg", "image/png", "image/webp"]), data: base64 }),
  z.object({ kind: z.literal("pdf"), name: z.string().min(1).max(200), data: base64 }),
]);
export type AttachmentInput = z.infer<typeof AttachmentInput>;

export class AttachmentError extends Error {}

/** A photo the tools can look at again (analyze_meal_photo). */
export interface Photo {
  mime: "image/jpeg" | "image/png" | "image/webp";
  bytes: Uint8Array;
}

export interface PreparedAttachments {
  /** Content blocks added to the user's latest message. */
  blocks: ContentBlock[];
  photos: Photo[];
}

const FORMAT: Record<Photo["mime"], ImageFormat> = { "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp" };

export async function prepareAttachments(items: AttachmentInput[]): Promise<PreparedAttachments> {
  const blocks: ContentBlock[] = [];
  const photos: Photo[] = [];
  for (const a of items) {
    const bytes = new Uint8Array(Buffer.from(a.data, "base64"));
    if (a.kind === "image") {
      if (bytes.length > MAX_IMAGE_BYTES) throw new AttachmentError("photo is too large (max 4 MB)");
      photos.push({ mime: a.mime, bytes });
      blocks.push({ text: `[Photo ${photos.length}]` }, { image: { format: FORMAT[a.mime], source: { bytes } } });
    } else {
      blocks.push({ text: await pdfText(a.name, bytes) });
    }
  }
  return { blocks, photos };
}

/** A PDF's text layer. Throws AttachmentError if it isn't a readable PDF. */
export async function readPdf(name: string, bytes: Uint8Array): Promise<{ pages: number; text: string }> {
  if (bytes.length > MAX_PDF_BYTES) throw new AttachmentError(`${name} is too large (max 10 MB)`);
  try {
    const pdf = await getDocumentProxy(bytes);
    const r = await extractText(pdf, { mergePages: true });
    return { pages: r.totalPages, text: String(r.text).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() };
  } catch {
    throw new AttachmentError(`couldn't read ${name}; is it a PDF?`);
  }
}

async function pdfText(name: string, bytes: Uint8Array): Promise<string> {
  const { pages, text } = await readPdf(name, bytes);
  if (!text) return `[Attached PDF "${name}", ${pages} pages: it has no text layer (probably scanned), so its content can't be read.]`;
  const cut = text.length > MAX_PDF_CHARS;
  return `[Attached PDF "${name}", ${pages} pages${cut ? `, first ${MAX_PDF_CHARS} characters` : ""}]\n${cut ? text.slice(0, MAX_PDF_CHARS) : text}\n[End of PDF]`;
}

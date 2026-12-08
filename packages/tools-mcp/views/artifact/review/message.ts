import {
  COMMENT_LIMITS,
  type CommentPlace,
} from "../../../../../shared/presentation/comments"

type Placed = { place?: CommentPlace | undefined }

/** One line of the message: a comment, an edit, or a reply, with the id the Agent answers. */
export type MessageItem =
  | ({ kind: "comment"; id: string; quote: string; text: string } & Placed)
  | ({
      kind: "edit"
      id: string
      old: string
      new: string
      prefix?: string | undefined
      suffix?: string | undefined
    } & Placed)
  | { kind: "reply"; id: string; on: string; text: string }

// Characters that reorder text or hide it: bidirectional controls, the
// zero-width and other invisible format characters, and the tag characters.
const INVISIBLE =
  /[\u00AD\u061C\u115F\u1160\u17B4\u17B5\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/gu

/** Text on one line, with nothing invisible left in it. */
const oneLine = (text: string) =>
  text.replace(INVISIBLE, "").replace(/\s+/gu, " ")

/** Text on one line, with nothing invisible left in it or space around it. */
export const cleanText = (text: string) => oneLine(text).trim()

/** A quote, clean and cut at the store's quote limit. */
const quoteOf = (text: string) => {
  const clean = cleanText(text)
  return clean.length > COMMENT_LIMITS.quote
    ? `${clean.slice(0, COMMENT_LIMITS.quote - 1)}…`
    : clean
}

/**
 * Where an item is, as the person reads it, before its quote: `line 14`,
 * `page 2`, `Sheet1!B3`, or a CSV file's `B3`; nothing for a block, which
 * only draws it.
 */
function where({ place }: Placed) {
  const cell =
    place?.cell &&
    (place.sheet ? `${cleanText(place.sheet)}!${place.cell}` : place.cell)
  const label =
    cell ||
    (place?.line
      ? `line ${place.line}`
      : place?.page
        ? `page ${place.page}`
        : "")
  return label ? `${label} ` : ""
}

const passage = (edit: Extract<MessageItem, { kind: "edit" }>, side: string) =>
  `"${edit.prefix ? `…${edit.prefix}` : ""}${side}${edit.suffix ? `${edit.suffix}…` : ""}"`

function line(item: MessageItem) {
  switch (item.kind) {
    case "comment":
      return `${item.id} · ${where(item)}"${quoteOf(item.quote)}" — ${cleanText(item.text)}`
    case "reply":
      return `${item.id} · reply on "${quoteOf(item.on)}" — ${cleanText(item.text)}`
    case "edit": {
      // An edit keeps its spaces, which are part of the change.
      const clean = {
        ...item,
        prefix: item.prefix && oneLine(item.prefix),
        suffix: item.suffix && oneLine(item.suffix),
      }
      return `${item.id} · ${where(item)}${passage(clean, oneLine(item.old))} → ${passage(clean, oneLine(item.new))}`
    }
  }
}

/**
 * The one message a send makes: a fixed opening line naming the file, so it
 * never starts as a command, then one line per item, each with its id. Every
 * quote and note is on one line with nothing invisible in it, and every
 * quote is cut at 300 characters.
 */
export function buildMessage({
  file,
  items,
}: {
  file: string
  items: readonly MessageItem[]
}) {
  const edits = items.some((item) => item.kind === "edit")
  const notes = items.some((item) => item.kind !== "edit")
  const opener =
    edits && notes
      ? "Comments and edits on"
      : edits
        ? "Edits on"
        : "Comments on"
  // A blank line between lines keeps each its own where the message renders as Markdown.
  return [`${opener} ${cleanText(file)}`, ...items.map(line)].join("\n\n")
}

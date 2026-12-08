import {
  COMMENT_LIMITS,
  type CommentPlace,
} from "../../../../../shared/presentation/comments"
import { csvAddress, parseCsv } from "../csv"
import { EDIT_FORMATS, kit, type EditState, type Format, type Run } from "./kit"

/**
 * One edit as the store keeps it. A Markdown edit is its old and new source
 * with a few words of source around it; an HTML or Word edit is the block's
 * old text and its new fragment, so the Agent finds the block; a cell's is
 * its old and new value, at its place.
 */
export type FileEdit = {
  old: string
  new: string
  prefix?: string | undefined
  suffix?: string | undefined
  place?: CommentPlace | undefined
}

/** Each kind of file the layer reviews. */
export type ReviewKind = keyof typeof EDIT_FORMATS | "code" | "pdf"

/** The formats an edit keeps in a kind of file, and whether it takes edits. */
export const editFormats = (kind: ReviewKind): Format[] | undefined =>
  kind in EDIT_FORMATS
    ? EDIT_FORMATS[kind as keyof typeof EDIT_FORMATS]
    : undefined

/** Whether a kind of file's edits are cells' values. */
export const editsCells = (kind: ReviewKind | undefined) =>
  kind === "csv" || kind === "sheet"

const plain = (text: string) => [[text]] satisfies Run[]

/**
 * A Markdown block's edit, from its source before and after: the changed
 * words and a few unchanged words of source each side, at most the store's
 * context each. `undefined` when the source did not change.
 */
export function markdownEdit(
  before: string,
  after: string
): FileEdit | undefined {
  if (before === after) return undefined
  const keys = kit.editKeys(kit.enc(plain(before)), kit.enc(plain(after)))
  const prefix = kit.plainOf(keys.pre).slice(-COMMENT_LIMITS.context)
  const suffix = kit.plainOf(keys.suf).slice(0, COMMENT_LIMITS.context)
  return {
    old: kit.plainOf(keys.oldK),
    new: kit.plainOf(keys.newK),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  }
}

const around = (edit: FileEdit, side: string) =>
  `${edit.prefix ?? ""}${side}${edit.suffix ?? ""}`

/**
 * One block of a version of the file: its text as it reads, and its content
 * as the view writes it back, Markdown or an HTML fragment; a cell's also
 * names its place.
 */
export type FileBlock = {
  text: string
  ser: string
  cell?: string | undefined
  sheet?: string | undefined
}

/** Text as it reads: on one line, each run of space one. */
const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim()

/** An element's text as it reads: on one line, each run of space one. */
export const blockText = (element: Element) =>
  oneLine(element.textContent ?? "")

/** One cell as a block: its value as it reads, at its address and sheet. */
export const cellBlock = (
  value: string,
  cell: string,
  sheet?: string
): FileBlock => ({ text: oneLine(value), ser: oneLine(value), cell, sheet })

/** Every cell a CSV file's preview shows, by address, its header as row 1. */
export function csvBlocks(text: string) {
  const [header = [], ...rows] = parseCsv(text).rows
  const cells = (row: readonly string[], at: number | "header") =>
    row.map((value, column) => cellBlock(value, csvAddress(at, column)))
  return [...cells(header, "header"), ...rows.flatMap(cells)]
}

/**
 * Whether a version holds a cell's edit: applied when the cell at its place
 * reads the new value, not applied when it reads the old, gone otherwise.
 */
export function cellEditState(
  blocks: readonly FileBlock[],
  edit: FileEdit
): EditState {
  const value =
    blocks.find(
      ({ cell, sheet }) =>
        cell === edit.place?.cell && sheet === edit.place?.sheet
    )?.text ?? ""
  return value === edit.new
    ? "applied"
    : value === edit.old
      ? "notapplied"
      : "gone"
}

const LEAF = "p,h1,h2,h3,h4,h5,h6,li,td,th,dt,dd,figcaption,caption"

/**
 * The blocks an edit can take in rendered Markdown: each paragraph, heading,
 * list item and table cell that holds no other, written back as Markdown.
 */
export function markdownBlocks(root: Element): FileBlock[] {
  return [...root.querySelectorAll(LEAF)]
    .filter((element) => !element.querySelector(LEAF))
    .map((element) => ({
      text: blockText(element),
      ser: kit.runsMarkdown(kit.readRuns(element, EDIT_FORMATS.markdown)),
    }))
}

/** Every element of an HTML file, as its text and its fragment cut down to an edit's formats. */
export function htmlBlocks(html: string): FileBlock[] {
  const body = new DOMParser().parseFromString(html, "text/html").body
  return [...body.querySelectorAll("*")]
    .filter((element) => !element.closest("script,style,template,noscript"))
    .map((element) => ({
      text: blockText(element),
      ser: kit.runsHtml(kit.readRuns(element, EDIT_FORMATS.html)),
    }))
}

/**
 * Whether a version whose blocks are `blocks` holds a Markdown edit: applied
 * when a block has its new words, formats and context; not applied when one
 * still has the old; gone when none has either.
 */
export function markdownEditState(
  blocks: readonly FileBlock[],
  edit: FileEdit
): EditState {
  if (blocks.some(({ ser }) => ser.includes(around(edit, edit.new))))
    return "applied"
  if (blocks.some(({ ser }) => ser.includes(around(edit, edit.old))))
    return "notapplied"
  return "gone"
}

/**
 * Whether a version holds an HTML edit: applied when an element reads as the
 * new fragment, formats included; not applied when one still reads as the
 * block's old text; gone when neither does.
 */
export function htmlEditState(
  blocks: readonly FileBlock[],
  edit: FileEdit
): EditState {
  const wanted = htmlFragment(edit.new)
  if (blocks.some(({ ser }) => ser === wanted)) return "applied"
  if (blocks.some(({ text }) => text === edit.old)) return "notapplied"
  return "gone"
}

/** An HTML fragment cut down to the formats an HTML edit keeps. */
export function htmlFragment(html: string) {
  const body = new DOMParser().parseFromString(html, "text/html").body
  return kit.runsHtml(kit.readRuns(body, EDIT_FORMATS.html))
}

/**
 * The view's own Markdown, as `runsMarkdown` writes it, read back as runs:
 * bold, italic, inline code, links, and backslash escapes.
 */
export function markdownRuns(source: string): Run[] {
  const chars: { ch: string; m: Record<string, unknown> }[] = []
  const go = (text: string, marks: Record<string, unknown>) => {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]!
      if (ch === "\\" && i + 1 < text.length) {
        chars.push({ ch: text[++i]!, m: marks })
      } else if (ch === "`") {
        const end = text.indexOf("`", i + 1)
        if (end < 0) {
          chars.push({ ch, m: marks })
          continue
        }
        for (const c of text.slice(i + 1, end))
          chars.push({ ch: c, m: { ...marks, c: 1 } })
        i = end
      } else if (text.startsWith("**", i)) {
        const end = closing(text, "**", i + 2)
        if (end < 0) {
          chars.push({ ch, m: marks })
          continue
        }
        go(text.slice(i + 2, end), { ...marks, b: 1 })
        i = end + 1
      } else if (ch === "_" && !/[\p{L}\p{N}]/u.test(text[i - 1] ?? "")) {
        const end = closing(text, "_", i + 1)
        if (end < 0) {
          chars.push({ ch, m: marks })
          continue
        }
        go(text.slice(i + 1, end), { ...marks, i: 1 })
        i = end
      } else if (ch === "[") {
        const end = closing(text, "](", i + 1)
        const close = end < 0 ? -1 : text.indexOf(")", end + 2)
        if (close < 0) {
          chars.push({ ch, m: marks })
          continue
        }
        go(text.slice(i + 1, end), {
          ...marks,
          href: text.slice(end + 2, close),
        })
        i = close
      } else chars.push({ ch, m: marks })
    }
  }
  go(source, {})
  return kit.runsOfChars(chars as Parameters<typeof kit.runsOfChars>[0])
}

/**
 * Where `token` next closes in `text` from `from`, past escapes and code; an
 * `_` closes only where no letter or digit follows it.
 */
function closing(text: string, token: string, from: number) {
  for (let i = from; i < text.length; i++) {
    if (text[i] === "\\") {
      i++
      continue
    }
    if (text[i] === "`") {
      const end = text.indexOf("`", i + 1)
      if (end < 0) return -1
      i = end
      continue
    }
    if (
      text.startsWith(token, i) &&
      (token !== "_" || !/[\p{L}\p{N}]/u.test(text[i + 1] ?? ""))
    )
      return i
  }
  return -1
}

/**
 * A Markdown edit laid over the block that holds its old words: the block's
 * text, and its content with the new words, as HTML. `undefined` when no
 * block holds them.
 */
export function layMarkdownEdit(blocks: readonly FileBlock[], edit: FileEdit) {
  const before = around(edit, edit.old)
  const block = blocks.find(({ ser }) => ser.includes(before))
  if (!block) return undefined
  const at = block.ser.indexOf(before)
  const ser =
    block.ser.slice(0, at) +
    around(edit, edit.new) +
    block.ser.slice(at + before.length)
  return { block: block.text, html: kit.runsHtml(markdownRuns(ser)) }
}

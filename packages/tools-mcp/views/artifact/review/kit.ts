/**
 * The formats an edit may set: bold, italic, inline code (Markdown only), and
 * an https link.
 */
export type Format = "b" | "i" | "c" | "href"

/** One stretch of text with the formats it has. */
export type Marks = { b?: 1; i?: 1; c?: 1; href?: string }

/** A passage as runs of text, each with its formats. */
export type Run = [text: string, marks?: Marks]

/**
 * A passage found again by its quote and a little of the text around it, as
 * the W3C Web Annotation text quote selector finds it.
 */
export type Anchor = { quote: string; prefix: string; suffix: string }

/**
 * One edit's change, as two keyed strings (each character followed by one
 * private-use character naming its formats, so a plain string search finds
 * text and formatting together), with the unchanged words around it.
 */
export type EditKeys = {
  /** The text before the change, from the passage's start. */
  start: number
  pre: string
  oldK: string
  newK: string
  suf: string
  /** Whether the passage goes on past the context on either side. */
  lead: boolean
  trail: boolean
}

/** Whether a version of the file holds an edit. */
export type EditState = "applied" | "notapplied" | "gone"

/**
 * The view's text, anchor and edit helpers. It references nothing outside its
 * own body, so the relay in an HTML file's frame runs the same code from its
 * source; every other caller takes it from `reviewKit()` once.
 */
export function reviewKit() {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" })
  /** Every word in `text` by the browser's word boundaries, Hebrew too. */
  const wordSegs = (text: string): [number, number][] =>
    [...segmenter.segment(text)]
      .filter((part) => part.isWordLike)
      .map((part) => [part.index, part.index + part.segment.length])
  /** A range that starts or ends inside a word, widened to the whole word. */
  const snapToWords = (text: string, start: number, end: number) => {
    let a = start
    let b = end
    for (const [x, y] of wordSegs(text)) {
      if (x < a && a < y) a = x
      if (x < b && b < y) b = y
    }
    return [a, b] as [number, number]
  }
  /**
   * What a selection quotes: trimmed of the space around it and widened to
   * whole words; `undefined` when nothing but space is selected.
   */
  const widen = (text: string, start: number, end: number) => {
    let a = Math.max(0, Math.min(start, end))
    let b = Math.min(text.length, Math.max(start, end))
    while (a < b && /\s/u.test(text[a]!)) a++
    while (b > a && /\s/u.test(text[b - 1]!)) b--
    if (b <= a) return undefined
    return snapToWords(text, a, b)
  }

  /** The quote at `[start, end)` of `text`, with `size` characters each side. */
  const anchorAt = (
    text: string,
    start: number,
    end: number,
    size = 32
  ): Anchor => ({
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - size), start),
    suffix: text.slice(end, end + size),
  })
  /**
   * Where `anchor`'s quote is in `text`: of every place it occurs, the one
   * whose surroundings best match its prefix and suffix, the first on a tie;
   * `undefined` when the quote is gone.
   */
  const findAnchor = (text: string, anchor: Anchor) => {
    const { quote, prefix, suffix } = anchor
    if (!quote) return undefined
    let best: [number, number] | undefined
    let bestScore = -1
    for (
      let at = text.indexOf(quote);
      at >= 0;
      at = text.indexOf(quote, at + 1)
    ) {
      let before = 0
      while (
        before < prefix.length &&
        at - before - 1 >= 0 &&
        text[at - before - 1] === prefix[prefix.length - before - 1]
      )
        before++
      let after = 0
      const end = at + quote.length
      while (
        after < suffix.length &&
        end + after < text.length &&
        text[end + after] === suffix[after]
      )
        after++
      if (before + after > bestScore) {
        bestScore = before + after
        best = [at, end]
      }
    }
    return best
  }

  // Each character is written with one private-use character after it that
  // names its formats, so "9%" is not "**9%**" to a plain string search.
  const hrefs: (string | undefined)[] = [undefined]
  const hrefId = (href: string) => {
    let at = hrefs.indexOf(href)
    if (at < 0) {
      at = hrefs.length
      hrefs.push(href)
    }
    return at
  }
  const markCode = (m: Marks | undefined) =>
    String.fromCharCode(
      0xe000 +
        (m?.b ? 1 : 0) +
        (m?.i ? 2 : 0) +
        (m?.c ? 4 : 0) +
        8 * (m?.href ? hrefId(m.href) : 0)
    )
  const codeMarks = (code: string): Marks => {
    const n = code.charCodeAt(0) - 0xe000
    const m: Marks = {}
    if (n & 1) m.b = 1
    if (n & 2) m.i = 1
    if (n & 4) m.c = 1
    const href = hrefs[n >> 3]
    if (href) m.href = href
    return m
  }
  const enc = (runs: readonly Run[]) =>
    runs
      .map(([text, m]) =>
        [...text.split("")].map((ch) => ch + markCode(m)).join("")
      )
      .join("")
  const dec = (k: string): Run[] => {
    const out: [string, Marks, string][] = []
    for (let i = 0; i < k.length; i += 2) {
      const last = out[out.length - 1]
      if (last && last[2] === k[i + 1]) last[0] += k[i]
      else out.push([k[i]!, codeMarks(k[i + 1]!), k[i + 1]!])
    }
    return out.length
      ? out.map(([text, m]) => (Object.keys(m).length ? [text, m] : [text]))
      : [[""]]
  }
  const plainOf = (k: string) => {
    let text = ""
    for (let i = 0; i < k.length; i += 2) text += k[i]
    return text
  }
  const textOf = (runs: readonly Run[]) => runs.map(([text]) => text).join("")
  type Char = { ch: string; m: Marks }
  const charsOf = (runs: readonly Run[]): Char[] =>
    runs.flatMap(([text, m]) =>
      text.split("").map((ch) => ({ ch, m: { ...m } }))
    )
  const runsOfChars = (chars: readonly Char[]) =>
    dec(chars.map(({ ch, m }) => ch + markCode(m)).join(""))

  const isHttps = (value: string) => {
    try {
      const url = new URL(value)
      return url.protocol === "https:" && url.hostname !== ""
    } catch {
      return false
    }
  }
  /**
   * What survives an edit: only the formats `allow` names, links only to
   * https addresses, and no format starting or ending on a space.
   */
  const tidy = (runs: readonly Run[], allow: readonly Format[]) => {
    const chars = charsOf(runs).map(({ ch, m }) => {
      const kept: Marks = {}
      if (m.b && allow.includes("b")) kept.b = 1
      if (m.i && allow.includes("i")) kept.i = 1
      if (m.c && allow.includes("c")) kept.c = 1
      if (m.href && allow.includes("href") && isHttps(m.href))
        kept.href = m.href
      return { ch, m: kept }
    })
    for (const key of allow) {
      for (let i = 0; i < chars.length;) {
        const value = chars[i]!.m[key]
        if (!value) {
          i++
          continue
        }
        let j = i
        while (j < chars.length && chars[j]!.m[key] === value) j++
        for (let a = i; a < j && /\s/u.test(chars[a]!.ch); a++)
          delete chars[a]!.m[key]
        for (let z = j - 1; z >= i && /\s/u.test(chars[z]!.ch); z--)
          delete chars[z]!.m[key]
        i = j
      }
    }
    return runsOfChars(chars)
  }
  /** Runs with each stretch of space shown as one, and none at either end. */
  const collapse = (runs: readonly Run[]) => {
    const chars = charsOf(runs).filter(
      ({ ch }, i, all) =>
        !(/\s/u.test(ch) && (i === 0 || /\s/u.test(all[i - 1]!.ch)))
    )
    while (chars.length && /\s/u.test(chars[chars.length - 1]!.ch)) chars.pop()
    return runsOfChars(
      chars.map(({ ch, m }) => ({ ch: /\s/u.test(ch) ? " " : ch, m }))
    )
  }
  /**
   * A block's content as runs: its text as it reads, on one line, with only
   * the formats `allow` names, set by their tags or, as a Word document's
   * runs set them, by their own style; every other element keeps its text
   * alone, and a script, a style, or a template keeps nothing.
   */
  const readRuns = (root: Node, allow: readonly Format[]) => {
    const out: Run[] = []
    const walk = (node: Node, m: Marks) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          out.push([child.nodeValue ?? "", { ...m }])
          continue
        }
        if (child.nodeType !== 1) continue
        const element = child as Element
        const tag = element.tagName.toUpperCase()
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEMPLATE") continue
        if (tag === "BR") {
          out.push([" ", { ...m }])
          continue
        }
        const next: Marks = { ...m }
        const style = (element as HTMLElement).style as
          | CSSStyleDeclaration
          | undefined
        if (
          tag === "B" ||
          tag === "STRONG" ||
          style?.fontWeight === "bold" ||
          Number(style?.fontWeight) >= 600
        )
          next.b = 1
        if (tag === "I" || tag === "EM" || style?.fontStyle === "italic")
          next.i = 1
        if (tag === "CODE") next.c = 1
        else if (tag === "A" && element.getAttribute("href"))
          next.href = element.getAttribute("href")!
        walk(element, next)
      }
    }
    walk(root, {})
    return tidy(collapse(out.length ? out : [[""]]), allow)
  }
  const escapeHtml = (text: string) =>
    text.replace(
      /[&<>"']/gu,
      (ch) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[ch]!
    )
  /** Nests link, then bold, italic and code, as `wrap` writes each. */
  const nest = (
    runs: readonly Run[],
    leaf: (text: string, marks: Marks | undefined) => string,
    wrap: (key: Format, value: string | 1, inner: string) => string
  ) => {
    const order: Format[] = ["href", "b", "i", "c"]
    const go = (rs: readonly Run[], depth: number): string => {
      if (depth === order.length)
        return rs.map(([text, m]) => leaf(text, m)).join("")
      const key = order[depth]!
      let out = ""
      for (let i = 0; i < rs.length;) {
        const value = rs[i]![1]?.[key]
        let j = i
        while (j < rs.length && rs[j]![1]?.[key] === value) j++
        const inner = go(rs.slice(i, j), depth + 1)
        out += value ? wrap(key, value, inner) : inner
        i = j
      }
      return out
    }
    return go(runs, 0)
  }
  /** Runs as an HTML fragment of `strong`, `em`, `code` and `a` alone. */
  const runsHtml = (runs: readonly Run[]) =>
    nest(
      runs,
      (text) => escapeHtml(text),
      (key, value, inner) =>
        key === "href"
          ? `<a href="${escapeHtml(String(value))}">${inner}</a>`
          : `<${{ b: "strong", i: "em", c: "code" }[key]}>${inner}</${{ b: "strong", i: "em", c: "code" }[key]}>`
    )
  /** Runs as Markdown, its own special characters escaped in plain text. */
  const runsMarkdown = (runs: readonly Run[]) =>
    nest(
      runs,
      (text, m) =>
        m?.c
          ? text
          : text.replace(
              /[\\`*[\]]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu,
              "\\$&"
            ),
      (key, value, inner) =>
        key === "href"
          ? `[${inner}](${String(value)})`
          : key === "b"
            ? `**${inner}**`
            : key === "i"
              ? `_${inner}_`
              : `\`${inner}\``
    )

  const unit = (k: string, i: number) => k.substr(i * 2, 2)
  const wordAt = (k: string, i: number) =>
    i >= 0 && i < k.length / 2 && /[\p{L}\p{N}\p{M}_]/u.test(k[i * 2]!)
  /**
   * The changed span between a passage `before` and `after` (keyed strings),
   * widened to whole words: its start, and its end in each.
   */
  const changeRegion = (before: string, after: string) => {
    const nb = before.length / 2
    const na = after.length / 2
    let p = 0
    while (p < nb && p < na && unit(before, p) === unit(after, p)) p++
    let q = 0
    while (
      q < nb - p &&
      q < na - p &&
      unit(before, nb - 1 - q) === unit(after, na - 1 - q)
    )
      q++
    // Never mid-word: a letter or digit beside the change joins it.
    let start = p
    while (
      start > 0 &&
      wordAt(before, start - 1) &&
      (wordAt(before, start) || wordAt(after, start))
    )
      start--
    let endBefore = nb - q
    let endAfter = na - q
    while (
      endBefore < nb &&
      wordAt(before, endBefore) &&
      (wordAt(before, endBefore - 1) || wordAt(after, endAfter - 1))
    ) {
      endBefore++
      endAfter++
    }
    return [start, endBefore, endAfter] as const
  }
  /** One edit of a passage, as its change and up to a few words each side. */
  const editKeys = (before: string, after: string): EditKeys => {
    const [start, endBefore, endAfter] = changeRegion(before, after)
    const head = before.slice(0, start * 2)
    const tail = before.slice(endBefore * 2)
    const plainHead = plainOf(head)
    const plainTail = plainOf(tail)
    const preLength = (/(?:\S+\s+){0,2}\S*\s*$/u.exec(plainHead) ?? [""])[0]
      .length
    const sufLength = (/^(?:\s*\S+){0,3}/u.exec(plainTail) ?? [""])[0].length
    return {
      start,
      pre: head.slice(head.length - preLength * 2),
      oldK: before.slice(start * 2, endBefore * 2),
      newK: after.slice(start * 2, endAfter * 2),
      suf: tail.slice(0, sufLength * 2),
      lead: preLength < plainHead.length,
      trail: sufLength < plainTail.length,
    }
  }
  /** Pasted or dropped text, as plain text on one line. */
  const plainLine = (text: string) => text.replace(/\s*[\r\n]+\s*/gu, " ")

  return {
    wordSegs,
    snapToWords,
    widen,
    anchorAt,
    findAnchor,
    enc,
    dec,
    plainOf,
    textOf,
    charsOf,
    runsOfChars,
    isHttps,
    tidy,
    readRuns,
    runsHtml,
    runsMarkdown,
    escapeHtml,
    editKeys,
    plainLine,
  }
}

export type ReviewKit = ReturnType<typeof reviewKit>

/** The view's own kit, made once. */
export const kit = reviewKit()

/** The formats an edit keeps in a file's frame, an HTML file's or a Word document's. */
export const FRAME_FORMATS: Format[] = ["b", "i", "href"]

/**
 * The formats an edit keeps in each kind of file that takes edits: a cell
 * keeps none. Code and PDFs take comments alone.
 */
export const EDIT_FORMATS = {
  markdown: ["b", "i", "c", "href"],
  html: FRAME_FORMATS,
  docx: FRAME_FORMATS,
  csv: [],
  sheet: [],
} satisfies Record<string, Format[]>

/** The longest passage, before or after, an edit takes. */
export const EDIT_LIMIT = 2000

/** The most paragraphs a Word frame reports; each no longer than an edit takes. */
export const FRAME_BLOCKS = 10_000

import { AGENT_HTML_DOMAINS } from "../../../../../shared/presentation/views"

const SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "text/ecmascript",
  "application/ecmascript",
])

const fromAllowedCdn = (src: string) => {
  try {
    const url = new URL(src)
    return AGENT_HTML_DOMAINS.some(
      (domain) => new URL(domain).origin === url.origin
    )
  } catch {
    return false
  }
}

/**
 * Whether an HTML file runs its own scripts: an inline script, one loaded
 * from anywhere but the public CDNs `AGENT_HTML_DOMAINS` names, an event
 * handler attribute, or a `javascript:` link. Scripts from those CDNs style
 * a page and count as none.
 */
export function runsScripts(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html")
  for (const script of doc.querySelectorAll("script")) {
    const type = (script.getAttribute("type") ?? "").trim().toLowerCase()
    if (!SCRIPT_TYPES.has(type)) continue
    const src = script.getAttribute("src")
    if (src === null ? script.text.trim() !== "" : !fromAllowedCdn(src))
      return true
  }
  for (const element of doc.querySelectorAll("*")) {
    for (const { name, value } of element.attributes)
      if (
        name.startsWith("on") ||
        ((name === "href" || name === "src" || name === "action") &&
          /^\s*javascript:/iu.test(value))
      )
        return true
  }
  return false
}

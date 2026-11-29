import { localeCookieName, type Locale } from "./config"

export const localeChangeEvent = "aos-ui:locale-change"

export function readPreferredLocale(): Locale | null {
  const match = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${localeCookieName}=`))
  const value = match?.slice(localeCookieName.length + 1) ?? storedLocale()
  return value === "en" || value === "he" ? value : null
}

// The native app's page cannot write cookies, so the choice is also kept in
// the page's storage, which is all the app reads it from.
function storedLocale(): string | null {
  try {
    return localStorage.getItem(localeCookieName)
  } catch {
    return null
  }
}

export function setPreferredLocale(locale: Locale) {
  document.cookie = `${localeCookieName}=${locale}; Max-Age=31536000; Path=/; SameSite=Lax`
  try {
    localStorage.setItem(localeCookieName, locale)
  } catch {
    // Storage is unavailable; the cookie is the record.
  }
  window.dispatchEvent(
    new CustomEvent<Locale>(localeChangeEvent, { detail: locale })
  )
}

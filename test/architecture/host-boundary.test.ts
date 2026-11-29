// @vitest-environment node
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { expect, it } from "vitest"

/** Any module specifier naming a Tauri package, however it is written. */
const TAURI_SPECIFIER = /["'`]@tauri-apps\/[^"'`]*["'`]/u

/** What detecting the app looks like: its bridge, or its page origin. */
const APP_DETECTION = /__TAURI|tauri:\/\//u

async function productionFiles(root: string) {
  return (await readdir(root, { recursive: true }))
    .filter(
      (entry) => /\.tsx?$/u.test(entry) && !/\.test(-helpers)?\./u.test(entry)
    )
    .map((entry) => join(root, entry))
}

// The host module is the one place that knows "in the app": everything else
// asks it, so no other browser file loads Tauri or looks for it.
it("keeps Tauri and the detection of the app inside src/host", async () => {
  const files = await productionFiles("src")
  expect(files.length).toBeGreaterThan(0)
  const outside: string[] = []
  for (const file of files) {
    if (file.startsWith(join("src", "host"))) continue
    const source = await readFile(file, "utf8")
    if (TAURI_SPECIFIER.test(source) || APP_DETECTION.test(source))
      outside.push(file)
  }
  expect(outside).toEqual([])
})

// @vitest-environment node

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"

const root = resolve(import.meta.dirname, "../..")

const tracked = (...pathspecs: string[]) =>
  execFileSync("git", ["ls-files", "-z", "--", ...pathspecs], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)

/**
 * The maintainer's own deployment files, in the tracked aos-deploy skill: not
 * part of the product, but a setting they set is one a doc may name.
 */
const DEPLOY_SKILL_FILES = ".agents/skills/aos-deploy/compose/**"

/**
 * What an operator reads or sets: docs, tracked skills (the aos-deploy
 * skill's Compose files and environment example included), and configuration.
 */
const operatorFacing = tracked(
  "*.md",
  ":!.superpowers/**",
  ".agents/skills/aos-deploy/**",
  "shared/install/**",
  "shared/invite-link/**",
  ".env*.example",
  "Dockerfile*"
)

/** The source, images, and deployment files a setting has to be read or set in. */
const code = tracked(
  "*.ts",
  "*.tsx",
  "*.mjs",
  "*.rs",
  "*.sh",
  "*.json",
  "Dockerfile*",
  DEPLOY_SKILL_FILES
).filter((path) => !/\.(?:test|bun-spec)\.tsx?$|^(?:e2e|test)\//u.test(path))

const read = (path: string) => readFileSync(resolve(root, path), "utf8")

/**
 * Where "lane" means something other than a listener: a queue's or a work
 * stream's lane. Each entry is one file and the exact phrase it may keep.
 */
const UNRELATED_LANES: ReadonlyArray<readonly [path: string, phrase: string]> =
  [
    [
      "docs/superpowers/plans/2026-09-14-complete-hermes-v1.md",
      "run-control lane",
    ],
  ]

describe("deployment terms", () => {
  it("names no bundled reverse proxy in docs, skills, or configuration", () => {
    const named = operatorFacing.filter((path) => /caddy/iu.test(read(path)))
    expect(named).toEqual([])
  })

  it("calls a listener a listener, never a lane, outside the listed unrelated meanings", () => {
    const found = operatorFacing.flatMap((path) => {
      let text = read(path)
      for (const [allowed, phrase] of UNRELATED_LANES)
        if (allowed === path) text = text.replaceAll(phrase, "")
      return /\blanes?\b/iu.test(text) ? [path] : []
    })
    expect(found).toEqual([])
  })

  it("names only AOS_UI_* and HARNESS_GW_* settings that code or the deployment files read or set", () => {
    const KEY = /\b(?:AOS_UI|HARNESS_GW)_[A-Z0-9_]*[A-Z0-9]\b/gu
    const known = new Set(code.flatMap((path) => read(path).match(KEY) ?? []))
    const unknown = operatorFacing.flatMap((path) =>
      [...new Set(read(path).match(KEY) ?? [])]
        .filter((key) => !known.has(key))
        .map((key) => `${path}: ${key}`)
    )
    expect(unknown).toEqual([])
  })
})

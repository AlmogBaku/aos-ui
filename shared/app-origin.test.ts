import { describe, expect, it } from "vitest"

import { fileReadSettings } from "../packages/tools-mcp/file-reads"
import {
  APP_PAGE_ORIGIN,
  isFramingPageOrigin,
  readDeploymentOrigins,
} from "./listener-origins"
import { sandboxPagePolicy, sandboxPolicyOrigins } from "./mcp-app-sandbox"
import { parsePublicApplicationConfiguration } from "./runtime-config"

const PAGE_ORIGIN = "https://aos.example.test"
const SANDBOX = "https://sandbox.example.test"

const settings =
  (values: Record<string, string>) =>
  (name: string): string | undefined =>
    values[name]

const deployment = (values: Record<string, string>) =>
  readDeploymentOrigins(
    settings({
      AOS_UI_PUBLIC_ORIGIN: `${PAGE_ORIGIN},${APP_PAGE_ORIGIN}`,
      AOS_UI_MCP_APP_SANDBOX_ORIGIN: SANDBOX,
      ...values,
    })
  )

describe("the app's page origin among a deployment's origins", () => {
  it("is accepted beside https pages with an https sandbox", () => {
    expect(deployment({})).toEqual({
      publicOrigins: [PAGE_ORIGIN, APP_PAGE_ORIGIN],
      mcpAppSandboxOrigin: SANDBOX,
      mcpAppStableOrigins: undefined,
    })
    expect(
      parsePublicApplicationConfiguration({
        mode: "aos",
        publicOrigins: [PAGE_ORIGIN, APP_PAGE_ORIGIN],
        mcpAppSandboxOrigin: SANDBOX,
      })
    ).toMatchObject({
      status: "ready",
      origins: { publicOrigins: [PAGE_ORIGIN, APP_PAGE_ORIGIN] },
    })
  })

  it.each(["tauri://evil", "foo://localhost", "null", "tauri://localhost/"])(
    "is that one literal: %s is refused as a page",
    (origin) => {
      expect(isFramingPageOrigin(origin)).toBe(false)
      expect(() =>
        deployment({ AOS_UI_PUBLIC_ORIGIN: `${PAGE_ORIGIN},${origin}` })
      ).toThrow(/^AOS_UI_PUBLIC_ORIGIN: .* is not an exact origin/u)
      expect(
        parsePublicApplicationConfiguration({
          mode: "aos",
          publicOrigins: [PAGE_ORIGIN, origin],
          mcpAppSandboxOrigin: SANDBOX,
        })
      ).toEqual({ status: "unavailable", reason: "invalid-public-config" })
    }
  )

  it("may frame the sandbox page, beside the https pages", () => {
    const policy = sandboxPagePolicy(
      sandboxPolicyOrigins(deployment({})),
      new URLSearchParams()
    )
    const frameAncestors = /frame-ancestors ([^;]*)/u.exec(policy)?.[1]
    expect(frameAncestors?.split(" ")).toEqual([PAGE_ORIGIN, APP_PAGE_ORIGIN])
  })

  it("is never a sandbox origin or the stable origins", () => {
    expect(() =>
      deployment({ AOS_UI_MCP_APP_SANDBOX_ORIGIN: APP_PAGE_ORIGIN })
    ).toThrow(/^AOS_UI_MCP_APP_SANDBOX_ORIGIN: .* is not an exact origin/u)
    expect(() =>
      deployment({ AOS_UI_MCP_APP_STABLE_ORIGINS: "tauri://*.localhost" })
    ).toThrow(/^AOS_UI_MCP_APP_STABLE_ORIGINS: .* is not a wildcard origin/u)
    expect(
      parsePublicApplicationConfiguration({
        mode: "aos",
        publicOrigins: [PAGE_ORIGIN],
        mcpAppSandboxOrigin: APP_PAGE_ORIGIN,
      })
    ).toEqual({ status: "unavailable", reason: "invalid-public-config" })
  })

  it("is no tools MCP origin, as a page it answers at or as an upstream", () => {
    const { options } = fileReadSettings({
      AOS_UI_PUBLIC_ORIGIN: `${PAGE_ORIGIN},${APP_PAGE_ORIGIN}`,
    })
    expect(options.origins).toEqual([PAGE_ORIGIN])
    expect(() =>
      fileReadSettings({
        AOS_UI_PUBLIC_ORIGIN: `${PAGE_ORIGIN},${APP_PAGE_ORIGIN}`,
        AOS_UI_TOOLS_MCP_UPSTREAMS: `${APP_PAGE_ORIGIN}=http://gateway:4100`,
      })
    ).toThrow(/^AOS_UI_TOOLS_MCP_UPSTREAMS: /u)
  })

  it.each([
    // Beside an https page, as ever.
    [`${PAGE_ORIGIN},${APP_PAGE_ORIGIN}`, "http://sandbox.localhost:3000"],
    // Nor does it stand in for one: the app's page is secure and not loopback.
    [APP_PAGE_ORIGIN, "http://sandbox.localhost:3000"],
    [APP_PAGE_ORIGIN, "http://sandbox.example.test"],
    [
      `http://localhost:3000,${APP_PAGE_ORIGIN}`,
      "http://sandbox.localhost:3000",
    ],
  ])(
    "never makes an http sandbox acceptable (%s framing %s)",
    (pages, sandbox) => {
      expect(() =>
        deployment({
          AOS_UI_PUBLIC_ORIGIN: pages,
          AOS_UI_MCP_APP_SANDBOX_ORIGIN: sandbox,
        })
      ).toThrow(
        /^AOS_UI_MCP_APP_SANDBOX_ORIGIN (must be https:|is a loopback origin)/u
      )
    }
  )
})

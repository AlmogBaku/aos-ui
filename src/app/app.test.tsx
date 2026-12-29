import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { App, RuntimeErrorBoundary } from "./app"

vi.mock("@/runtime-adapters/fixture", () => ({
  runtimeAdapter: {
    mode: "fixture",
    Provider: ({
      locale,
      config: { composerFeatures },
    }: {
      locale: string
      config: {
        composerFeatures: {
          modelSelectorEnabled: boolean
          contextEnabled: boolean
        }
      }
    }) => (
      <div
        data-testid="fixture-app"
        data-model-selector-enabled={composerFeatures.modelSelectorEnabled}
        data-context-enabled={composerFeatures.contextEnabled}
      >
        {locale}
      </div>
    ),
  },
}))
vi.mock("@/components/theme-provider", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("@/runtime-adapters/aos", () => ({
  GuestAosSurface: ({ inviteToken }: { inviteToken?: string }) => (
    <div data-invite-token={inviteToken} data-testid="guest-app">
      guest
    </div>
  ),
}))

beforeEach(() => {
  document.cookie = "aos-ui-locale=en; Max-Age=31536000; Path=/"
  window.history.replaceState({}, "", "/agent-aster/thread-market")
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ mode: "fixture" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe("App", () => {
  it.each([
    undefined,
    { mode: "unknown" },
    { mode: "hermes", baseUrl: "/hermes", token: "not-public" },
  ])(
    "does not fall back to demo for invalid configuration %j",
    async (configuration) => {
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(JSON.stringify(configuration) ?? "", {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
      render(<App />)
      expect(await screen.findByRole("alert")).toBeVisible()
      expect(screen.queryByTestId("fixture-app")).not.toBeInTheDocument()
    }
  )

  it("loads public runtime configuration without changing a direct workspace URL", async () => {
    render(<App />)

    expect(await screen.findByTestId("fixture-app")).toHaveTextContent("en")
    expect(fetch).toHaveBeenCalledWith("/runtime-config.json", {
      cache: "no-store",
    })
    expect(window.location.pathname).toBe("/agent-aster/thread-market")
  })

  it("says an address deeper than a Session does not exist, and leads back", async () => {
    window.history.replaceState({}, "", "/home/anakin/report.md")
    render(<App />)

    const back = await screen.findByRole("link", {
      name: "Back to the workspace",
    })
    expect(screen.queryByTestId("fixture-app")).not.toBeInTheDocument()
    fireEvent.click(back)
    expect(await screen.findByTestId("fixture-app")).toBeVisible()
    expect(window.location.pathname).toBe("/")
  })

  it("loads the provider-neutral guest surface without a runtime configuration", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify({ surface: "guest" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
    render(<App />)
    expect(await screen.findByTestId("guest-app")).toBeVisible()
    expect(screen.queryByTestId("fixture-app")).not.toBeInTheDocument()
  })

  it("retains an invitation fragment before runtime configuration loads", async () => {
    let resolveConfiguration!: (response: Response) => void
    vi.mocked(fetch).mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        resolveConfiguration = resolve
      })
    )
    window.history.replaceState({}, "", "/#invite=early-secret")

    render(<App />)

    expect(window.location.hash).toBe("#invite=early-secret")
    resolveConfiguration(
      new Response(JSON.stringify({ surface: "guest" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    )
    expect(await screen.findByTestId("guest-app")).toHaveAttribute(
      "data-invite-token",
      "early-secret"
    )
    expect(window.location.hash).toBe("#invite=early-secret")
  })

  it("migrates a locale-prefixed deep link to the compact URL and preference", async () => {
    window.history.replaceState({}, "", "/he/agent-aster/thread-market")

    render(<App />)

    expect(await screen.findByTestId("fixture-app")).toHaveTextContent("he")
    expect(window.location.pathname).toBe("/agent-aster/thread-market")
    expect(document.cookie).toContain("aos-ui-locale=he")
  })
})

describe("RuntimeErrorBoundary", () => {
  it("shows a localized recovery action when a lazy runtime fails", () => {
    function BrokenRuntime(): never {
      throw new Error("chunk unavailable")
    }

    render(
      <RuntimeErrorBoundary locale="en">
        <BrokenRuntime />
      </RuntimeErrorBoundary>
    )

    expect(screen.getByRole("alert")).toHaveTextContent(
      "The runtime could not be loaded"
    )
    expect(screen.getByRole("button", { name: "Reload" })).toBeVisible()
  })
})

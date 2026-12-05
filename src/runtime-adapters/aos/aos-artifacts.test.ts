import { describe, expect, it, vi } from "vitest"

import { ArtifactMissingError } from "@/artifacts/browser-artifact-adapter"

import { AosArtifactAdapter } from "./aos-artifacts"
import { HgwClientError, HgwRemoteClient } from "@harness-gw/sdk"

describe("AOS artifact resolver", () => {
  it("resolves the history-bound artifact reference directly in its selected Session", async () => {
    const readArtifact = vi.fn(
      async () => new Blob(["pdf"], { type: "application/pdf" })
    )
    const adapter = new AosArtifactAdapter({ readArtifact })

    await expect(
      adapter.resolve({
        artifact: {
          id: "artifact-1",
          filename: "brief.pdf",
          source: { type: "provider", reference: "artifact-1" },
        },
        agentId: "researcher",
        sessionId: "session-1",
        signal: new AbortController().signal,
      })
    ).resolves.toBeInstanceOf(Blob)
    expect(readArtifact).toHaveBeenCalledWith(
      "session-1",
      "artifact-1",
      expect.any(AbortSignal)
    )
  })

  it("rejects a provider reference that is not the normalized artifact id", async () => {
    const readArtifact = vi.fn(async () => new Blob())
    const adapter = new AosArtifactAdapter({ readArtifact })

    await expect(
      adapter.resolve({
        artifact: {
          id: "artifact-1",
          filename: "brief.pdf",
          source: { type: "provider", reference: "artifact:artifact-1" },
        },
        agentId: "researcher",
        sessionId: "session-1",
        signal: new AbortController().signal,
      })
    ).rejects.toThrow("AOS artifact reference is invalid")
    expect(readArtifact).not.toHaveBeenCalled()
  })

  it("presents bytes the provider pruned apart from a provider outage", async () => {
    const resolveWith = (error: HgwClientError) =>
      new AosArtifactAdapter({
        readArtifact: vi.fn(async () => {
          throw error
        }),
      }).resolve({
        artifact: {
          id: "artifact-1",
          filename: "reply.mp3",
          mimeType: "audio/mpeg",
          source: { type: "provider", reference: "artifact-1" },
        },
        agentId: "researcher",
        sessionId: "session-1",
        signal: new AbortController().signal,
      })

    await expect(
      resolveWith(new HgwClientError("artifact-missing", "Artifact not found"))
    ).rejects.toBeInstanceOf(ArtifactMissingError)
    await expect(
      resolveWith(new HgwClientError("provider-unavailable"))
    ).rejects.toBeInstanceOf(HgwClientError)
  })

  describe("reading a linked artifact through the listener's own client", () => {
    /** What the Session projector makes of an `artifact://art-1` link. */
    const linked = {
      id: "art-1",
      filename: "notes.md",
      mimeType: "text/markdown",
      source: { type: "provider" as const, reference: "art-1" },
    }
    const fetcher = () =>
      vi.fn<typeof fetch>(
        async () =>
          new Response("# Notes", {
            headers: { "content-type": "text/markdown" },
          })
      )
    const resolve = (client: HgwRemoteClient, sessionId: string) =>
      new AosArtifactAdapter(client).resolve({
        artifact: linked,
        agentId: "researcher",
        sessionId,
        signal: new AbortController().signal,
      })

    it("reads an operator's artifact from its Session with same-origin credentials", async () => {
      const fetch = fetcher()
      const client = new HgwRemoteClient({ fetcher: fetch })
      client.adoptSessionOwnership("session-1", "researcher")

      await expect(resolve(client, "session-1")).resolves.toBeInstanceOf(Blob)
      const [input, init] = fetch.mock.calls[0]!
      expect(String(input)).toBe(
        "/api/v1/agents/researcher/sessions/session-1/artifacts/art-1"
      )
      expect(init?.credentials).toBe("same-origin")
      expect(new Headers(init?.headers).has("authorization")).toBe(false)
    })
  })
})

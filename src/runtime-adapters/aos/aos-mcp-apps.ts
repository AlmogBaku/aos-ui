import { ArtifactMissingError } from "@/artifacts/browser-artifact-adapter"

import {
  McpAppFilesRefusedError,
  McpAppOpenInterruptedError,
  McpAppResourceReadError,
  type McpAppAdapter,
  type McpAppTarget,
} from "../contracts"
import {
  HgwClientError,
  McpAppFileReadError,
  type HgwRemoteClient,
  type McpAppSubject,
} from "@harness-gw/sdk"

type McpAppClient = Pick<
  HgwRemoteClient,
  | "openMcpApp"
  | "callMcpAppTool"
  | "readMcpAppResource"
  | "renewMcpAppFiles"
  | "updateMcpAppModelContext"
>

/** A client error no retry fixes: every 4xx but the rate limit's 429. */
function refusal(error: unknown): error is HgwClientError {
  return (
    error instanceof HgwClientError &&
    error.status !== undefined &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 429
  )
}

/** The part of a target the gateway's path names under its Session. */
function subjectOf(target: McpAppTarget): McpAppSubject {
  return "toolCallId" in target
    ? { toolCallId: target.toolCallId }
    : { artifactId: target.artifactId }
}

/**
 * A tool call id or a published Artifact id is all an App request names: the
 * gateway resolves the view's resource and MCP server from the Session this
 * client authorizes, so the browser never addresses a server or a resource
 * URI of its own. An Artifact's view calls no tool and tells the model nothing.
 */
export class AosMcpAppAdapter implements McpAppAdapter {
  constructor(private readonly client: McpAppClient) {}

  open: McpAppAdapter["open"] = (target, signal) =>
    this.client
      .openMcpApp(target.sessionId, subjectOf(target), signal)
      .catch((error: unknown) => {
        // A pruned Artifact is a permanent, presentable state, as its bytes are.
        if (
          error instanceof HgwClientError &&
          error.kind === "artifact-missing"
        )
          throw new ArtifactMissingError()
        throw refusal(error) ? error : new McpAppOpenInterruptedError()
      })

  callTool: McpAppAdapter["callTool"] = async (input) => {
    if (!("toolCallId" in input))
      throw new Error("A published Artifact's view calls no tool")
    return this.client.callMcpAppTool(input.sessionId, input.toolCallId, {
      name: input.name,
      arguments: input.arguments,
    })
  }

  readResource: McpAppAdapter["readResource"] = (input) =>
    this.client
      .readMcpAppResource(input.sessionId, subjectOf(input), {
        uri: input.uri,
      })
      .catch((error: unknown) => {
        // The gateway names why it or the view's server refused a file read.
        throw error instanceof McpAppFileReadError
          ? new McpAppResourceReadError(error.reason)
          : error
      })

  renewFiles: McpAppAdapter["renewFiles"] = (target) =>
    this.client
      .renewMcpAppFiles(target.sessionId, subjectOf(target))
      .catch((error: unknown) => {
        throw refusal(error)
          ? new McpAppFilesRefusedError(error.message)
          : error
      })

  updateModelContext: McpAppAdapter["updateModelContext"] = async (input) => {
    if (!("toolCallId" in input))
      throw new Error("A published Artifact's view has no model context")
    const { content, structuredContent } = input
    await this.client.updateMcpAppModelContext(
      input.sessionId,
      input.toolCallId,
      { content, structuredContent }
    )
  }
}

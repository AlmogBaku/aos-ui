"use client"

import { useEffect, useMemo, useRef } from "react"
import { createAcpConnection, createAcpWorkspaceClient } from "@harness-gw/sdk"

import type { WorkspaceAdapter } from "@/runtime-adapters/contracts"
import { tabAcpLogger, tabConnectionOptions } from "./acp/tab"
import { withAgentCreation } from "./aos-agent-creation"
import { createGatewayClient } from "./gateway-client"
import { gatewaySocket, OPERATOR_CLIENT_INFO } from "./gateway-socket"

/** One connection to the gateway and the workspace client over it. */
export type SettingsConnection = {
  workspace: WorkspaceAdapter
  /** Opens the socket; idempotent. */
  start(): void
  close(): void
}

/**
 * The app's settings window's own connection to the gateway, built as the
 * workspace's is (`composition.tsx`), so its Agents tab reads and writes the
 * catalog through it. It opens no thread, Session or draft, and nothing until
 * `start`.
 */
export function connectSettingsWorkspace(): SettingsConnection {
  const logger = tabAcpLogger()
  const connection = createAcpConnection({
    ...gatewaySocket(),
    clientInfo: OPERATOR_CLIENT_INFO,
    ...tabConnectionOptions(),
  })
  const client = withAgentCreation(
    createAcpWorkspaceClient({
      connection,
      rest: createGatewayClient(),
      logger,
    }),
    { logger }
  )
  return {
    workspace: client,
    start: () => connection.start(),
    close() {
      client.dispose()
      connection.close()
    },
  }
}

/**
 * The settings window's workspace while `enabled`, over the connection
 * `connect` makes, which closes when `enabled` turns false or the window
 * goes; undefined otherwise.
 */
export function useSettingsWorkspace(
  enabled: boolean,
  connect: () => SettingsConnection = connectSettingsWorkspace
): WorkspaceAdapter | undefined {
  const opened = useMemo(
    () => (enabled ? connect() : undefined),
    [connect, enabled]
  )
  const mounted = useRef<SettingsConnection | undefined>(undefined)
  // Connecting is an effect, never a render side effect; as in the
  // workspace, closing waits out Strict Mode's replay of the effect.
  useEffect(() => {
    if (!opened) return
    mounted.current = opened
    opened.start()
    return () => {
      mounted.current = undefined
      queueMicrotask(() => {
        if (mounted.current !== opened) opened.close()
      })
    }
  }, [opened])
  return opened?.workspace
}

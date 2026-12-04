import { currentHost } from "@/host"
import { buildWorkspacePathname } from "@/lib/workspace-routing"

/**
 * The address that opens a Session in a browser: the deployment's own origin
 * and the workspace path. Inside the app the page's origin is the bundled UI,
 * which no one else can open, so the link names the stored deployment instead;
 * `null` while the app has none stored.
 */
export function sessionLink(agentId: string, sessionId: string): string | null {
  const origin = currentHost().deploymentOrigin()
  if (!origin) return null
  return new URL(buildWorkspacePathname({ agentId, sessionId }), origin).href
}

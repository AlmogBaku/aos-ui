"use client"

import { Menu } from "@base-ui/react/menu"
import { Plus, Search, Settings, SquarePen, X } from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { MenuPopup, useMenuPopupMount } from "@/components/ui/menu-popup"
import { getLocaleDirection, type Locale } from "@/lib/i18n/config"
import { listTime } from "@/lib/relative-time"
import { cn } from "@/lib/utils"
import { isDraftAgentId } from "@/runtime-adapters/draft-agents"
import type {
  SessionActionCapabilities,
  SessionSearchResult,
} from "@/runtime-adapters/contracts"

import { agentRowLabel } from "./agent-row-label"
import {
  AgentRowContextMenu,
  type AgentRowMenuHandlers,
} from "./agent-row-menu"
import { AttentionBadge } from "./attention-badge"
import type {
  MobileAgentSessionCatalog,
  MobileNavigatorCopy,
} from "./mobile-navigator"
import styles from "./mobile-home.module.css"
import {
  SessionRowContextMenu,
  withSessionLinks,
  type SessionRowMenuHandlers,
} from "./session-row-menu"
import {
  PhoneSessionDot,
  PhoneSessionSkeleton,
  phoneSessionStatus,
  PhoneSessionText,
} from "./phone-session-row"
import {
  matchedSession,
  useProviderSessionSearch,
  type SessionSearch,
} from "./use-session-search"
import { useToday } from "./use-today"
import type { WorkspaceAgent, WorkspaceSession } from "./workspace-shell"

type HomeSession = {
  agent: WorkspaceAgent
  session: WorkspaceSession
  /** Found by the provider alone: its menu arrives once it is loaded. */
  unloaded?: boolean
}

/** An Agent's own page lists the rest. */
const RECENT_SESSIONS = 30

/**
 * Every Agent's Sessions as one list: who waits for the person first, then
 * the pinned, then the latest.
 */
export function recentSessions(
  agents: readonly WorkspaceAgent[],
  catalogs: readonly MobileAgentSessionCatalog[]
): HomeSession[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]))
  const rank = ({ session }: HomeSession) =>
    session.status === "waiting-for-input" ? 0 : session.pinned ? 1 : 2
  const seen = new Set<string>()
  return catalogs
    .flatMap(({ agentId, openSessions, historySessions }) => {
      const agent = byId.get(agentId)
      if (!agent || isDraftAgentId(agentId)) return []
      return [...openSessions, ...historySessions].flatMap((session) => {
        if (seen.has(session.sessionId)) return []
        seen.add(session.sessionId)
        return [{ agent, session }]
      })
    })
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        b.session.updatedAt.localeCompare(a.session.updatedAt)
    )
}

/** The provider's matches no list holds yet, of the Agents shown, newest first. */
function unloadedMatches(
  found: readonly SessionSearchResult[],
  agents: readonly WorkspaceAgent[],
  catalogs: readonly MobileAgentSessionCatalog[]
): HomeSession[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]))
  // An archived Session stays on its Agent's page.
  const known = new Set(
    catalogs.flatMap((catalog) =>
      [
        ...catalog.openSessions,
        ...catalog.historySessions,
        ...catalog.archivedSessions,
      ].map(({ sessionId }) => sessionId)
    )
  )
  return found
    .flatMap((match) => {
      const agent = byId.get(match.agentId)
      return agent && !known.has(match.sessionId)
        ? [{ agent, session: matchedSession(match), unloaded: true }]
        : []
    })
    .sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt))
}

/**
 * The phone's first screen: the Agents' faces, then the latest Sessions of
 * all of them. A face opens its Agent; a row opens its Session.
 */
export function MobileHome({
  title,
  agents,
  selectedAgentId,
  sessionsByAgentId,
  locale,
  copy,
  availability,
  loading = false,
  sessionMenu,
  agentMenu,
  bell,
  footer,
  renderAgentIcon,
  onActionError,
  onSettings,
  onOpenAgent,
  onOpenSession,
  onCreateSession,
  onNewAgent,
  onSearch,
}: {
  title: string
  agents: readonly WorkspaceAgent[]
  selectedAgentId: string | null
  sessionsByAgentId: readonly MobileAgentSessionCatalog[]
  locale: Locale
  copy: MobileNavigatorCopy
  availability?: SessionActionCapabilities | null
  /** The catalog has not answered yet: its shape stands in for it. */
  loading?: boolean
  sessionMenu?: SessionRowMenuHandlers
  agentMenu?: (agent: WorkspaceAgent) => AgentRowMenuHandlers
  bell?: ReactNode
  /** What the browser keeps here and the app keeps in its Settings. */
  footer?: ReactNode
  renderAgentIcon: (agent: WorkspaceAgent, size: number) => ReactNode
  onActionError?: (error: unknown) => void
  onSettings?: () => void
  onOpenAgent: (agentId: string) => void
  onOpenSession: (agentId: string, sessionId: string) => void
  onCreateSession: (agentId: string) => void
  onNewAgent?: () => void
  /** Also finds Sessions no list has loaded yet. */
  onSearch?: SessionSearch
}) {
  const [query, setQuery] = useState("")
  const now = useToday()
  const needle = query.trim().toLocaleLowerCase(locale)
  const matches = (...texts: (string | undefined)[]) =>
    texts.some((text) => text?.toLocaleLowerCase(locale).includes(needle))
  const faces = agents.filter((agent) => matches(agent.name, agent.description))
  const { matches: found, searching } = useProviderSessionSearch(
    onSearch,
    query.trim()
  )
  const foundIds = new Set(found?.map(({ sessionId }) => sessionId))
  const loaded = recentSessions(agents, sessionsByAgentId)
  const sessions = [
    ...loaded.filter(
      ({ agent, session }) =>
        matches(session.title, agent.name) || foundIds.has(session.sessionId)
    ),
    ...unloadedMatches(found ?? [], agents, sessionsByAgentId),
  ].slice(0, RECENT_SESSIONS)
  const faceSize = 56

  return (
    <>
      <div className={styles.tools}>
        {onSettings ? (
          <span className={styles.held} data-hold="">
            <Button
              variant="ghost"
              size="icon"
              type="button"
              className={styles.glass}
              aria-label={copy.preferences}
              onClick={onSettings}
            >
              <Settings aria-hidden="true" />
            </Button>
          </span>
        ) : (
          <span />
        )}
        {bell ? (
          <span className={styles.bell} data-hold="end">
            {bell}
          </span>
        ) : null}
      </div>
      <div className={styles.scroll}>
        {/* The app needs no introduction to whoever opened it; focus and a screen
            reader still land on a name. */}
        <h2 className="sr-only" tabIndex={-1} data-mobile-navigator-heading>
          {title}
        </h2>

        <nav
          className={styles.faces}
          data-five={agents.length + (onNewAgent ? 1 : 0) === 5 || undefined}
          aria-label={copy.agents}
        >
          {loading && !agents.length
            ? [0, 1, 2, 3].map((face) => (
                <span key={face} className={styles.face} aria-hidden="true">
                  <Skeleton className="size-14 rounded-full motion-reduce:animate-none" />
                  <Skeleton className="h-3 w-12 rounded-full motion-reduce:animate-none" />
                </span>
              ))
            : null}
          {faces.map((agent) => (
            <AgentRowContextMenu
              key={agent.id}
              agentId={agent.id}
              locale={locale}
              copy={copy.agentMenu}
              {...agentMenu?.(agent)}
            >
              <button
                type="button"
                className={styles.face}
                aria-label={agentRowLabel(
                  agent,
                  agent.id === selectedAgentId,
                  copy.agentRow
                )}
                onClick={() => onOpenAgent(agent.id)}
              >
                <span className={styles.portrait}>
                  <span className={styles.round}>
                    {renderAgentIcon(agent, faceSize)}
                  </span>
                  <AttentionBadge
                    level={agent.attention}
                    runningLabel={copy.agentRow.running}
                    muted={agent.muted}
                  />
                </span>
                <bdi>{agent.name}</bdi>
              </button>
            </AgentRowContextMenu>
          ))}
          {onNewAgent && !needle ? (
            <button type="button" className={styles.face} onClick={onNewAgent}>
              <span
                className={cn(styles.portrait, styles.newAgent)}
                style={{ inlineSize: faceSize, blockSize: faceSize }}
              >
                <Plus aria-hidden="true" />
              </span>
              <span>{copy.newAgent}</span>
            </button>
          ) : null}
        </nav>

        <section aria-label={copy.sessions}>
          {sessions.map(({ agent, session, unloaded }) => (
            <SessionRow
              key={session.sessionId}
              agent={agent}
              session={session}
              now={now}
              locale={locale}
              copy={copy}
              availability={availability}
              handlers={
                unloaded
                  ? {}
                  : withSessionLinks(
                      sessionMenu ?? {},
                      agent.id,
                      copy.sessionMenu,
                      (error) => onActionError?.(error)
                    )
              }
              icon={renderAgentIcon(agent, 40)}
              onOpen={() => onOpenSession(agent.id, session.sessionId)}
            />
          ))}
          {loading && !sessions.length ? (
            <div role="status">
              <span className="sr-only">{copy.loadingMoreSessions}</span>
              {[0, 1, 2, 3].map((row) => (
                <div key={row} className={styles.row} aria-hidden="true">
                  <PhoneSessionSkeleton>
                    <Skeleton className="size-10 flex-none rounded-full motion-reduce:animate-none" />
                  </PhoneSessionSkeleton>
                </div>
              ))}
            </div>
          ) : searching ? (
            <p className={styles.empty} role="status">
              {copy.searchingSessions}
            </p>
          ) : !sessions.length && !(needle && faces.length) ? (
            <div className={styles.empty}>
              <p>
                {needle
                  ? copy.nothingFound
                  : agents.length
                    ? copy.noSessions
                    : copy.noAgents}
              </p>
              {needle ? (
                <Button variant="ghost" onClick={() => setQuery("")}>
                  {copy.clearSearch}
                </Button>
              ) : null}
            </div>
          ) : sessions.length && !needle ? (
            <p className={styles.hint}>{copy.holdForMore}</p>
          ) : null}
        </section>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </div>

      <div className={styles.bottom} data-hold="bottom">
        <label className={cn(styles.glass, styles.search)}>
          <Search aria-hidden="true" />
          <input
            type="search"
            aria-label={copy.search}
            placeholder={copy.search}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          {query ? (
            <button
              type="button"
              className={styles.clear}
              aria-label={copy.clearSearch}
              onClick={() => setQuery("")}
            >
              <X aria-hidden="true" />
            </button>
          ) : null}
        </label>
        <NewSession
          agents={agents.filter(({ id }) => !isDraftAgentId(id))}
          locale={locale}
          label={copy.newSession}
          heading={copy.newSessionWith}
          renderAgentIcon={renderAgentIcon}
          onCreateSession={onCreateSession}
        />
      </div>
    </>
  )
}

function SessionRow({
  agent,
  session,
  locale,
  copy,
  availability,
  handlers,
  icon,
  now,
  onOpen,
}: HomeSession & {
  now: Date
  locale: Locale
  copy: MobileNavigatorCopy
  availability?: SessionActionCapabilities | null
  handlers: SessionRowMenuHandlers
  icon: ReactNode
  onOpen: () => void
}) {
  const status = phoneSessionStatus(session.status, copy)
  const time = listTime(session.updatedAt, now, locale)
  return (
    <SessionRowContextMenu
      session={session}
      copy={copy.sessionMenu}
      locale={locale}
      availability={availability}
      handlers={handlers}
    >
      <div className={styles.rowHolder}>
        <button
          type="button"
          className={styles.row}
          aria-label={[
            `${copy.openSession}: ${session.title}`,
            agent.name,
            status && `${copy.statusLabel}: ${status}`,
            session.unread && copy.unread,
            session.pinned && copy.pinned,
            session.platform && copy.platform[session.platform],
            time,
          ]
            .filter(Boolean)
            .join(", ")}
          onClick={onOpen}
        >
          <PhoneSessionDot session={session} copy={copy} />
          <span className={styles.round}>{icon}</span>
          <PhoneSessionText
            session={session}
            agentName={agent.name}
            now={now}
            locale={locale}
            copy={copy}
          />
        </button>
      </div>
    </SessionRowContextMenu>
  )
}

/** Starts a Session with the one Agent there is, or asks which. */
function NewSession({
  agents,
  locale,
  label,
  heading,
  renderAgentIcon,
  onCreateSession,
}: {
  agents: readonly WorkspaceAgent[]
  locale: Locale
  label: string
  heading: string
  renderAgentIcon: (agent: WorkspaceAgent, size: number) => ReactNode
  onCreateSession: (agentId: string) => void
}) {
  const popup = useMenuPopupMount()
  if (!agents.length) return null
  return (
    <Menu.Root {...popup.rootProps}>
      <Menu.Trigger
        render={
          <Button
            variant="default"
            size="icon"
            className={cn(styles.glass, styles.tint)}
          />
        }
        aria-label={label}
        data-morphs=""
      >
        <SquarePen aria-hidden="true" />
      </Menu.Trigger>
      {popup.mounted ? (
        <MenuPopup
          entries={{
            heading,
            items: agents.map((agent) => ({
              id: agent.id,
              label: agent.name,
              icon: (
                <span className={styles.menuFace}>
                  {renderAgentIcon(agent, 28)}
                </span>
              ),
              onSelect: () => onCreateSession(agent.id),
            })),
          }}
          dir={getLocaleDirection(locale)}
          morphs
        />
      ) : null}
    </Menu.Root>
  )
}

type CommandCopy = { title: string; description: string }

export type Dictionary = {
  productName: string
  artifacts: {
    outputs: string
    open: string
    download: string
    loading: string
    loadFailed: string
    unavailable: string
    missing: string
    missingDetail: string
    missingFileDetail: string
    downloadFailed: string
    audio: string
    video: string
    playbackSpeed: string
    fileTooLarge: string
  }
  activity: {
    title: string
    /** The counts a bell or an Agent row names; `{count}` is substituted. */
    unreadCount: string
    waitingCount: string
    failedCount: string
    /** The inbox's two groups, and its one message while both are empty. */
    waitingGroup: string
    unreadGroup: string
    mutedGroup: string
    emptyTitle: string
    emptyDetail: string
    markAllRead: string
    markRead: string
    sessionFallback: string
    /** A waiting row's state, as its accessible name reads it. */
    waitingForInput: string
    /** Questions after the one shown; `{count}` is substituted. */
    requestMore: string
    turnFailed: string
    /** A row for an Agent the creator just made; `{name}` is substituted. */
    agentIsReady: string
    /** A notification's or notice's state, by category; failure reads `turnFailed`. */
    needsInput: string
    turnFinished: string
    dismiss: string
    settings: string
    backToActivity: string
    browserNotifications: string
    notConfigured: string
    permissionGranted: string
    permissionDenied: string
    unsupported: string
    /** The one-time ask that replaces a silent permission opt-in. */
    askTitle: string
    askClosed: string
    askAccept: string
    askDecline: string
    /** Whether alerts also arrive while no AOS tab is open. */
    whenClosed: string
    pushOn: string
    pushNotYet: string
    pushBlocked: string
    pushInsecure: string
    pushNotConfigured: string
    pushUnsupported: string
    pushIosHint: string
    sound: string
    install: string
    activeSessionOnly: string
    activityUnavailable: string
    connectionError: string
    completion: string
    failure: string
    input: string
    /** Body when a push payload cannot be read; carries nothing else. */
    pushGeneric: string
  }
  workspace: {
    agents: string
    sessions: string
    agentDetails: string
    recentSessions: string
    manageAgents: string
    conversation: string
    resizeArtifact: string
    fixtureLabel: string
    /** The runtime refused the gateway's credential, wherever it shows. */
    signInRefused: string
    /** The gateway's Tailscale node waits for an operator to sign it in. */
    tailnetNotice: string
    /** Why to sign in, and that the current address keeps working. */
    tailnetNoticeNote: string
    tailnetConnect: string
  }
  mobileNavigation: {
    backToAgents: string
    search: string
    searchSessions: string
    searchingSessions: string
    openSessions: string
    history: string
    preferences: string
    clearSearch: string
    loadMoreSessions: string
    loadingMoreSessions: string
    noSearchResults: string
    /** Neither an Agent nor a Session matches. */
    nothingFound: string
    newSessionWith: string
    /** The Session menu has no button on a phone. */
    holdForMore: string
    /** "Back to {name}" */
    backTo: string
    removeOpenSession: string
    selected: string
    lastSelected: string
    archived: string
    noArchivedSessions: string
  }
  actions: {
    newAgent: string
    newSession: string
    /** The `/new` slash command's menu description. */
    newSessionCommand: string
    openAgents: string
    openAgentDetails: string
    closePanel: string
    closeSession: string
    closeTab: string
    sessionActions: string
    agentActions: string
    rename: string
    renameSessionTitle: string
    sessionTitleLabel: string
    save: string
    cancel: string
    pinSession: string
    unpinSession: string
    markUnread: string
    archiveSession: string
    unarchiveSession: string
    branchSession: string
    copySessionLink: string
    copySessionLinkFailed: string
    openSessionInApp: string
    openLinksInApp: string
    /** The `/fork` and `/branch` slash commands' menu description. */
    deleteSession: string
    deleteSessionTitle: string
    deleteSessionDescription: string
    deleteSessionConfirm: string
    /** Named on a Session action the selected runtime does not perform. */
    actionUnavailable: string
    undo: string
    tabClosed: string
    sessionArchived: string
    agentHidden: string
    searchConversation: string
    conversationMenu: string
    openSession: string
    showAgentDetails: string
    hideAgentDetails: string
    /** Removes one Agent from the rail, the same visibility rule as management. */
    hideAgent: string
    showAgent: string
    /** Retires an unfinished creator interview, which owns nothing else. */
    discardDraft: string
    /** Silences an Agent's notifications everywhere, or brings them back. */
    muteNotifications: string
    unmuteNotifications: string
    switchToEnglish: string
    switchToHebrew: string
  }
  /**
   * The workspace's slash commands: a title for the palette and the keyboard
   * reference, a description for the `/` menu, and the usage hint shown when a
   * draft cannot run as written. `/new` and `/branch` reuse `actions`.
   */
  commands: {
    resume: CommandCopy & { hint: string }
    /** `/branch` and `/fork`, after the optional name they take. */
    branch: CommandCopy & { hint: string }
    fork: CommandCopy & { hint: string }
    bg: CommandCopy & { hint: string }
    btw: CommandCopy & { hint: string }
    title: { description: string; hint: string }
    stop: CommandCopy
    steer: CommandCopy & { hint: string }
    queue: CommandCopy & { hint: string }
    model: CommandCopy & { hint: string }
    reasoning: CommandCopy & { hint: string }
    retry: CommandCopy
    undo: CommandCopy & { hint: string }
    copy: CommandCopy & { hint: string }
    context: CommandCopy
    help: CommandCopy
    palette: CommandCopy
    quit: { description: string }
    voice: CommandCopy
    /** A command's answer beside the composer; `{…}` is substituted. */
    notices: {
      noSession: string
      emptySession: string
      cannotFork: string
      cannotStartTurn: string
      cannotRename: string
      cannotSteer: string
      cannotRewind: string
      waitForRun: string
      answerPending: string
      nothingRunning: string
      noSessionNamed: string
      severalSessionsNamed: string
      noSuchModel: string
      severalModels: string
      noSuchEffort: string
      noSuchMessage: string
      copied: string
      copyFailed: string
      sidePromptIsCommand: string
      startedInBackground: string
      forked: string
      backgroundTurnRefused: string
      voiceUnavailable: string
    }
  }
  /** The tray above the composer that answers `/btw` from a hidden fork. */
  sideQuestions: {
    /** The tray's name for one question, and for several (`{count}`). */
    one: string
    several: string
    notSaved: string
    asking: string
    needsInput: string
    failed: string
    /** What the status icon of a row says. */
    status: Record<"asking" | "answered" | "needs-input" | "failed", string>
    copy: string
    copied: string
    continue: string
    dismiss: string
    dismissAll: string
  }
  appearance: {
    label: string
    light: string
    system: string
    dark: string
  }
  status: {
    active: string
    unknown: string
    label: string
    idle: string
    running: string
    attention: string
    waitingForInput: string
    failed: string
    unread: string
    pinned: string
    muted: string
    archived: string
  }
  /** "From {platform}" labels for Session row accessible names. */
  platform: {
    buzz: string
    whatsapp: string
    slack: string
    telegram: string
    discord: string
    email: string
  }
  /** Localized copy for the normalized `AOS_*` run failure codes. */
  runErrors: {
    HGW_CONNECTION_INTERRUPTED: string
    HGW_SEND_UNCERTAIN: string
    HGW_INTERACTION_UNCERTAIN: string
    HGW_INTERACTION_FAILED: string
    HGW_INTERACTION_EXPIRED: string
    HGW_INTERACTION_LOST: string
    HGW_PROVIDER_RUN_FAILED: string
    HGW_PROVIDER_AGENT_UNAVAILABLE: string
    HGW_PROVIDER_BILLING_FAILED: string
    HGW_PROVIDER_RETRYABLE_FAILURE: string
    HGW_PROVIDER_UNAVAILABLE: string
    HGW_SESSION_BUSY: string
    HGW_SESSION_IN_USE: string
    HGW_SESSION_LIMIT: string
    HGW_REQUEST_TOO_LARGE: string
    HGW_RESET_REQUIRED: string
    HGW_OUTCOME_UNKNOWN: string
    HGW_STOP_UNCERTAIN: string
    HGW_STREAM_OVERFLOW: string
    HGW_COMMAND_WITH_ATTACHMENTS: string
    HGW_REWIND_CONFLICT: string
    HGW_COMMAND_UNSUPPORTED: string
    AOS_NOTHING_TO_RESEND: string
    AOS_STOP_OFFLINE: string
    // Generic codes the guest boundary substitutes for a private failure.
    temporarily_unavailable: string
    rate_limited: string
    request_failed: string
  }
  /**
   * The System Notice headline a failed turn falls back to when neither a
   * normalized code nor provider text named the failure.
   */
  turnFailed: string
  /** Said under a failure whose message the provider never kept. */
  turnReturned: string
  /** Why a turn's files were not sent, said above `turnReturned`. */
  attachmentLimits: {
    /** One file alone is over; `{name}` and `{megabytes}` are substituted. */
    tooLarge: string
    /** The files together are over; `{megabytes}` is substituted. */
    tooLargeTogether: string
    /** `{count}` is substituted. */
    tooMany: string
  }
  /** The warning System Notice under a turn the model ended early. */
  turnStopped: {
    length: string
    contentFilter: string
  }
  /** The accessible names of the icons a runtime status line leads with. */
  notice: {
    kinds: {
      goal: string
      loop: string
      heartbeat: string
      process: string
      status: string
    }
  }
  /** The quiet divider a context compaction leaves in the conversation. */
  compaction: {
    running: string
    completed: string
    failed: string
  }
  empty: {
    addAgentTitle: string
    addAgentDescription: string
    noAgentSelected: string
    noAgents: string
    noSessions: string
    agentBuilderUnavailable: string
  }
  agentManagement: {
    description: string
    showInWorkspace: string
    notifications: string
    /** The wide list's column headers, short so the text gets the width. */
    visibleColumn: string
    notificationsColumn: string
    managedByProvider: string
    shownInWorkspace: string
    hiddenFromWorkspace: string
    loading: string
    loadFailed: string
    updateFailed: string
    muteFailed: string
    reorderFailed: string
    retry: string
    /** Names an Agent's drag handle. */
    reorderHandle: (name: string) => string
    /** The handle's role description, read in place of "button". */
    reorderRole: string
    /** How a keyboard moves a row, read when the handle is focused. */
    reorderInstructions: string
    /** Live announcements of a move, by the Agent's 1-based position. */
    reorderPickedUp: (name: string, position: number, count: number) => string
    reorderMoved: (name: string, position: number, count: number) => string
    reorderDropped: (name: string, position: number, count: number) => string
    reorderCancelled: (name: string) => string
    /** Heads the Agents hidden from the workspace, listed after the rest. */
    hiddenGroup: string
    /** Names the control that turns an Agent's name into a field. */
    editName: (name: string) => string
    /** Names the control that turns an Agent's description into a field. */
    editDescription: (name: string) => string
    /** The fields' accessible names, by the Agent they change. */
    nameField: (name: string) => string
    descriptionField: (name: string) => string
    /** Shown on an editable row that has no description yet. */
    describe: string
    addDescription: string
    phoneHint: string
    phoneHintReorder: string
    /** Refused locally: an Agent's name cannot be blank. */
    nameRequired: string
    /** Characters left, shown only as a field nears its limit. */
    charactersLeft: (count: number) => string
    nameFailed: string
    descriptionFailed: string
    /** Names a row's menu of further actions, by its Agent. */
    agentActions: (name: string) => string
    /** The menu item, and its accessible name by the Agent it archives. */
    archive: string
    archiveAgent: (name: string) => string
    unarchive: string
    unarchiveAgent: (name: string) => string
    /** The collapsed group of archived Agents, listed last, with its count. */
    archivedGroup: (count: number) => string
    /** Announced once the runtime confirms the change. */
    archived: (name: string) => string
    unarchived: (name: string) => string
    archiveFailed: string
    unarchiveFailed: string
  }
  creator: {
    kickoff: string
    draftLabel: string
    /** Leads a draft Agent's description, before its start time. */
    draftDescription: string
    discardTitle: string
    discardDescription: string
    createdPending: string
    createdHidden: string
  }
  accessibility: {
    selectedAgent: string
    skipToConversation: string
  }
  /**
   * The native app's own screens: the server address screen, a launch that
   * could not reach the stored address, the address in settings, and "update
   * the app". `errors` has one message per `ConnectErrorCode`
   * (`src/host/shell-contract.ts`); the shell's detail shows only beneath it.
   */
  nativeApp: {
    address: {
      title: string
      body: string
      label: string
      placeholder: string
      submit: string
      checking: string
      details: string
    }
    errors: {
      invalid_address: string
      unreachable: string
      invalid_config: string
      redirect_refused: string
      wrong_host: string
      gateway_error: string
      restart_required: string
      shell_error: string
      no_identity: string
      not_operator: string
      tailscale_sign_in: string
    }
    launch: {
      title: string
      waiting: string
      retry: string
      change: string
    }
    /** Onboarding: how the app reaches the deployment, before an address is stored. */
    onboarding: {
      body: string
      continue: string
      back: string
      /** The ways in, each with a hint line. */
      choices: {
        tailscale: string
        tailscaleHint: string
        device: string
        deviceHint: string
        otherTailnet: string
        otherTailnetHint: string
        address: string
        addressHint: string
      }
      /** Signing the built-in Tailscale node in. */
      signIn: {
        startingTitle: string
        starting: string
        title: string
        body: string
        copyLink: string
        copied: string
        /** Opens the sign-in link when it did not open by itself. */
        open: string
        reopen: string
        waiting: string
        approvalTitle: string
        approvalBody: string
        approvalWaiting: string
        failedTitle: string
        failedBody: string
        retry: string
      }
      /** Choosing a gateway on the tailnet. */
      servers: {
        title: string
        /** Followed by the login. */
        signedInAs: string
        signOut: string
        gateways: string
        refresh: string
        online: string
        others: string
        typeAddress: string
        checking: string
        connect: string
        noneTitle: string
        noneBody: string
        /** iOS, the device's own Tailscale connection: the name is typed. */
      }
      phone: {
        title: string
        body: string
        tailscale: string
        address: string
        signInBody: string
        foundTitle: string
        chooseTitle: string
        noneTitle: string
        noneBody: string
        signedInAs: string
        otherAccount: string
        open: string
        opening: string
        lookAgain: string
        looking: string
        addressTitle: string
        addressBody: string
        picture: {
          research: string
          reading: string
          inbox: string
          question: string
          send: string
          notYet: string
          sent: string
          builder: string
          passed: string
        }
      }
    }
    /**
     * The built-in Tailscale node was signed out (removed from the tailnet,
     * its key expired) while a server is stored: sign in again, keep it.
     */
    signInAgain: {
      title: string
      body: string
      starting: string
      connecting: string
      useOther: string
    }
    /** The names put above each turn when several are copied. */
    copiedTurns: { user: string; assistant: string }
    /** Settings › General on a Mac: agents using this Mac. */
    approvals: {
      /** `{agent}` and `{mac}` are names. */
      title: string
      /** `{time}` is one of `hours`. */
      body: string
      hours: Record<1 | 2 | 4 | 8, string>
      allow: string
      deny: string
      /** Said once the Mac has the yes. `{agent}` and `{mac}` are names. */
      allowed: string
      locked: string
      answerFailed: string
      pairTitle: string
      pairBody: string
      pair: string
      cancel: string
      pairing: string
      /** Said once both devices keep the pairing. `{mac}` is its name. */
      paired: string
      /** The Mac was not reached. `{mac}` is its name. */
      pairFailed: string
      pairCodeEnded: string
      pairInUse: string
      macs: string
      macsHint: string
      /** Settings, while no Mac is paired, and how to pair one. */
      noMac: string
      noMacHint: string
      macState: Record<"ready" | "away" | "removed", string>
      remove: string
    }
    macAccess: {
      heading: string
      allow: string
      /** What turning it on means. */
      footnote: string
      agents: {
        /** The row that connects another agent. */
        add: string
        addHint: string
        /** While nothing is connected, so on does not read as ready. */
        none: string
        noneHint: string
        choose: string
        connect: string
        cancel: string
        /** Sends an agent that has not connected the same message again. */
        fix: string
        disconnect: string
        /** Asked in the agent's row before Disconnect. */
        disconnectConfirm: string
        connecting: string
        /** `{machine}`, and in `used` also `{time}`. */
        using: string
        used: string
        unused: string
        /** It has its key and never reached this Mac with it. */
        disconnected: string
        failed: string
      }
      phones: {
        heading: string
        /** Under a paired phone's name. `{date}` is a day. */
        since: string
        pair: string
        hint: string
        start: string
        scan: string
        code: string
        cancel: string
        /** Said once a phone used the code. `{phone}` is its name. */
        paired: string
        done: string
        remove: string
        /** Why Pair is off while an agent may use the Mac. */
        inUse: string
        failed: string
      }
      control: string
      controlHint: string
      screen: string
      screenHint: string
      permit: string
      permitted: string
      limit: string
      hours: Record<1 | 2 | 4 | 8, string>
      asked: string
      onboarding: {
        title: string
        body: string
        start: string
        skip: string
        setupTitle: string
        setupBody: string
        /** Once the first of the two is allowed. */
        setupNext: string
        later: string
        doneTitle: string
        doneBody: string
        open: string
        /** The words inside the small Mac beside the steps. */
        picture: {
          notes: string
          /** What the agent types, in lines. */
          note: string
          work: string
          /** What the person types meanwhile. */
          draft: string
          working: string
          stop: string
        }
      }
      noTailscale: string
      failed: string
    }
    settings: {
      /** The settings window: its title, and what it says with no address stored. */
      title: string
      noAddress: string
      general: string
      address: string
      language: string
      /** The settings window's tabs, and the name of the row of them. */
      sections: string
      agents: string
      notifications: string
      /** How the app reaches the deployment. `{login}` is substituted. */
      connectsThrough: string
      on: string
      off: string
      tailscaleAs: string
      deviceTailscale: string
      /** Signing the built-in Tailscale node out, in two steps. */
      signOut: string
      signOutConfirm: string
      signOutAction: string
      signOutFailed: string
      signInAgain: string
      /** The built-in Tailscale node's name on the tailnet. */
      nodeName: {
        label: string
        hint: string
        save: string
        reset: string
        invalid: string
        saved: string
        afterRestart: string
        failed: string
      }
      /** The Agents tab and row, where no deployment answers. */
      agentsDescription: string
      agentsUnavailable: string
      /** The Notifications tab and group. */
      thisDevice: { macos: string; ios: string }
      notificationsOn: string
      notificationsBlocked: { macos: string; ios: string }
      openSystemSettings: { macos: string; ios: string }
      notifyAbout: string
      muteHint: string
      heading: string
      /** `{origin}` is substituted. */
      current: string
      change: string
      confirm: string
      confirmAction: string
      cancel: string
      forgetFailed: string
      /**
       * The gateway's own Tailscale node on the Server tab. `{url}` and
       * `{error}` are substituted; the `Bare` forms have nothing to substitute.
       */
      tailnet: string
      tailnetRunning: string
      tailnetRunningBare: string
      tailnetStarting: string
      tailnetWaiting: string
      tailnetOff: string
      tailnetFailed: string
      tailnetFailedBare: string
    }
    update: {
      title: string
      body: string
      /** The deployment, not the app, is on the older major. */
      deploymentTitle: string
      deploymentBody: string
      /** `{version}` is substituted. */
      version: string
      /** The Settings group of the app's updates (macOS). */
      heading: string
      checking: string
      upToDate: string
      checkFailed: string
      /** `{version}` is substituted. */
      available: string
      install: string
      installing: string
      /** `{percent}` is substituted. */
      downloading: string
      installFailed: string
      retry: string
      /** The Settings switch; updates are automatic unless it is off. */
      automatic: string
      /** The shell installing by itself; `{version}` is substituted. */
      installingVersion: string
      /** `{version}` is substituted. */
      installed: string
      /** Follows `installed` while updates are automatic. */
      restartsWhenIdle: string
      restartNow: string
    }
  }
}

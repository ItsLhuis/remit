export type Language = {
  code: string
  name: string
  isRtl: boolean
  translations: Translations
}

export type Translations = {
  common: {
    delivery: {
      noProvider: string
    }
    actions: {
      save: string
      saveChanges: string
      cancel: string
      delete: string
      edit: string
      create: string
      back: string
      next: string
      confirm: string
      continue: string
      close: string
      clear: string
      copy: string
      download: string
      refresh: string
      done: string
      search: string
      retry: string
      previous: string
      copyAllCodes: string
      showPassword: string
      hidePassword: string
    }
    fields: {
      email: string
      name: string
      password: string
      description: string
      country: string
      optional: string
      required: string
      selectCountry: string
      selectCurrency: string
      selectDate: string
    }
    status: {
      loading: string
      saving: string
      error: string
      success: string
      empty: string
      noResults: string
      copied: string
      yes: string
      no: string
    }
    chart: {
      noData: string
    }
    navigation: {
      account: string
      templates: string
      more: string
      morePages: string
      commandPalette: string
      commandSearchPlaceholder: string
      pagination: string
      goToPreviousPage: string
      goToNextPage: string
      breadcrumb: string
      sidebar: string
      sidebarDescription: string
      toggleSidebar: string
    }
    table: {
      selectAll: string
      selectRow: string
      columns: string
      toggleColumns: string
      noResults: string
      sortAscending: string
      sortDescending: string
      clearSelection: string
      selectedCount: string
      rowsPerPage: string
      rowsSelectedOfTotal: string
      page: string
      goToFirstPage: string
      goToPreviousPage: string
      goToNextPage: string
      goToLastPage: string
      goToPage: string
      clearFilter: string
      min: string
      max: string
      export: string
    }
  }
  errors: {
    notFound: string
    unauthorized: string
    forbidden: string
    validationFailed: string
    invalidRequestBody: string
    somethingWentWrong: string
    tooManyRequests: string
    sessionExpired: string
    networkError: string
    emailAlreadyInUse: string
    relatedRecordNotFound: string
    currencyUnavailable: string
    amountDecimals: string
    amountTooLarge: string
    page: {
      title: string
      description: string
    }
  }
  api: {
    errors: {
      unauthorized: string
    }
    validation: {
      pageInvalid: string
      perPageInvalid: string
      idInvalid: string
      unknownParameter: string
    }
  }
  mcp: {
    errors: {
      requestTooLarge: string
      batchUnsupported: string
    }
    validation: {
      unknownArgument: string
      searchInvalid: string
      dayInvalid: string
      statusInvalid: string
      flagInvalid: string
    }
  }
  fileUpload: {
    progress: string
    dismiss: string
    errors: {
      invalidType: string
      tooLarge: string
      uploadFailed: string
    }
  }
  attachments: {
    title: string
    description: string
    dropLabel: string
    label: string
    help: string
    countLabel: string
    addedBy: string
    addedByUnknown: string
    untitled: string
    download: string
    remove: string
    removeConfirmTitle: string
    removeConfirmDescription: string
    added: string
    removed: string
    empty: {
      title: string
      description: string
    }
    errors: {
      notFound: string
      parentNotFound: string
      notUploaded: string
      limitReached: string
      totalTooLarge: string
      invalidType: string
      tooLarge: string
      invalidKey: string
      addFailed: string
      removeFailed: string
    }
  }
  totp: {
    title: string
    codeLabel: string
    verifyCode: string
    invalidCode: string
    scanQr: string
    scanDescription: string
    manualEntryCode: string
    copyManualEntryCode: string
    useRecoveryCode: string
    useAuthenticator: string
    validation: {
      codeLength: string
      codeDigits: string
    }
  }
  recoveryCode: {
    label: string
    verify: string
    invalid: string
    description: string
    validation: {
      required: string
      format: string
    }
  }
  backupCodes: {
    title: string
    description: string
    confirm: string
    listTitle: string
    saveShort: string
    count: string
    singleUseWarning: string
  }
  health: {
    dashboard: {
      title: string
      description: string
      readyTitle: string
      readyDescription: string
      attentionTitle: string
      dataAttentionTitle: string
      issueSummary: string
    }
    status: {
      healthy: string
      attention: string
      error: string
      notSetup: string
      optional: string
      info: string
    }
    sections: {
      core: {
        title: string
        description: string
      }
      safety: {
        title: string
        description: string
      }
      integrations: {
        title: string
        description: string
      }
      empty: string
    }
    systemInfo: {
      title: string
      description: string
      versionLabel: string
      versionHint: string
      fingerprintLabel: string
      fingerprintHint: string
      changelogLink: string
      upgradeGuideLink: string
    }
    actions: {
      configureEmail: string
      configurePayments: string
    }
    fingerprint: {
      copyLabel: string
      copyTooltip: string
    }
    checks: {
      database: {
        title: string
        reachable: string
        unavailable: string
        reachableDetail: string
        unavailableDetail: string
      }
      email: {
        title: string
        notConfigured: string
        notConfiguredDetail: string
        testedOk: string
        testedDetail: string
        configured: string
        configuredDetail: string
      }
      stripe: {
        title: string
        notConfigured: string
        notConfiguredDetail: string
        testedOk: string
        testedDetail: string
        configured: string
        configuredDetail: string
      }
      errorTracking: {
        title: string
        notConfigured: string
        notConfiguredDetail: string
        configured: string
        configuredDetail: string
      }
      storage: {
        title: string
        notConfigured: string
        localWritable: string
        localWritableDetail: string
        localUnavailable: string
        localUnavailableDetail: string
        backupStorageMissing: string
        bucketReachable: string
        bucketReachableDetail: string
        bucketUnavailable: string
        bucketUnavailableDetail: string
      }
      backup: {
        destination: string
        lastFailure: string
        lastFailureReason: string
        title: string
        missing: string
        frequencyDetail: string
        lastSuccess: string
        neverFailed: string
        notRecorded: string
        staleDetail: string
        freshDetail: string
      }
      disk: {
        title: string
        used: string
        usageDetail: string
        highUsageDetail: string
        highInodesDetail: string
        unavailable: string
        unavailableDetail: string
      }
      migrations: {
        title: string
        upToDate: string
        upToDateDetail: string
        pending: string
        pendingDetail: string
        ahead: string
        aheadDetail: string
        unavailable: string
        unavailableDetail: string
      }
      publicUrl: {
        title: string
        detail: string
        invalid: string
        invalidDetail: string
        unreachable: string
        unreachableDetail: string
        untrustedCertificate: string
        untrustedCertificateDetail: string
      }
    }
  }
  auth: {
    panel: {
      taglineFirst: string
      taglineSecond: string
      description: string
      selfHosted: string
      openSource: string
      ownYourData: string
    }
    login: {
      metadataTitle: string
      title: string
      description: string
      submit: string
      invalidCredentials: string
      forgotPassword: string
      noSmtpHelpPrefix: string
      noSmtpHelpCommand: string
      noSmtpHelpSuffix: string
      validation: {
        emailInvalid: string
        passwordRequired: string
      }
    }
    changePassword: {
      metadataTitle: string
      title: string
      description: string
      currentPassword: string
      newPassword: string
      confirmPassword: string
      currentPasswordPlaceholder: string
      newPasswordPlaceholder: string
      confirmPasswordPlaceholder: string
      submit: string
      validation: {
        currentPasswordRequired: string
        passwordMin: string
        passwordUppercase: string
        passwordLowercase: string
        passwordNumber: string
        passwordSpecial: string
        confirmPasswordRequired: string
        passwordsMatch: string
      }
    }
    resetPassword: {
      metadataTitle: string
      title: string
      description: string
      newPassword: string
      confirmPassword: string
      newPasswordPlaceholder: string
      confirmPasswordPlaceholder: string
      submit: string
      failed: string
      invalidTitle: string
      invalidDescription: string
      backToLogin: string
      validation: {
        passwordMin: string
        passwordUppercase: string
        passwordLowercase: string
        passwordNumber: string
        passwordSpecial: string
        confirmPasswordRequired: string
        passwordsMatch: string
      }
    }
    register: {
      metadataTitle: string
      title: string
      description: string
      submit: string
      failed: string
      registrationClosed: string
      confirmPassword: string
      namePlaceholder: string
      emailPlaceholder: string
      passwordPlaceholder: string
      confirmPasswordPlaceholder: string
      passwordStrengthLabel: string
      passwordStrengthEmpty: string
      passwordStrengthWeak: string
      passwordStrengthMedium: string
      passwordStrengthStrong: string
      passwordStrengthVeryStrong: string
      passwordMinLength: string
      passwordUppercase: string
      passwordLowercase: string
      passwordNumber: string
      passwordSpecial: string
      validation: {
        nameRequired: string
        emailInvalid: string
        passwordMin: string
        passwordUppercase: string
        passwordLowercase: string
        passwordNumber: string
        passwordSpecial: string
        confirmPasswordRequired: string
        passwordsMatch: string
      }
    }
    signOut: {
      title: string
      description: string
      submit: string
    }
    totp: {
      authenticatorDescription: string
    }
  }
  app: {
    logoAlt: string
    metadata: {
      description: string
      dashboardTitle: string
      setupTitle: string
    }
    navigation: {
      dashboard: string
      leads: string
      clients: string
      projects: string
      time: string
      expenses: string
      proposals: string
      contracts: string
      invoices: string
      recurringInvoices: string
      creditNotes: string
      reports: string
      activity: string
      settings: string
      navigation: string
      configuration: string
      notifications: string
    }
  }
  dashboard: {
    title: string
    description: string
    currencyNote: string
    loading: string
    percentage: string
    periods: {
      label: string
      month: string
      quarter: string
      year: string
      all: string
      fixedWindow: string
    }
    position: {
      label: string
      hint: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      overdueLabel: string
      overdueHint: string
      overdueNone: string
      oldest: string
      viewAll: string
      agingTitle: string
      agingHint: string
      meterLabel: string
    }
    aging: {
      notDue: string
      days1To30: string
      days31To60: string
      days61Plus: string
      count: string
    }
    metrics: {
      revenue: string
      revenueHint: string
      expenses: string
      expensesHint: string
      net: string
      netHint: string
      unbilled: string
      unbilledHint: string
      unbilledSplit: string
      unbilledEmptyHint: string
      unbilledAction: string
      emptyHint: string
      trendLabel: string
      comparison: string
      comparisonNone: string
      up: string
      down: string
      flat: string
      upFromNothing: string
    }
    cashflow: {
      title: string
      description: string
      revenueSeries: string
      expenseSeries: string
      netSeries: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      tableCaption: string
      monthColumn: string
      revenueColumn: string
      expenseColumn: string
    }
    lifecycle: {
      title: string
      description: string
      unviewedNote: string
      allViewedNote: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      countColumn: string
      stages: {
        draft: string
        sent: string
        viewed: string
        overdue: string
        paid: string
      }
      hints: {
        draft: string
        sent: string
        viewed: string
        overdue: string
        paid: string
      }
    }
    attention: {
      title: string
      description: string
      emptyTitle: string
      emptyDescription: string
      more: string
      contextDetail: string
      kindLabels: {
        invoiceOverdue: string
        invoiceUnviewed: string
        proposalExpiring: string
        proposalStale: string
        contractUnsigned: string
        taskDue: string
      }
      details: {
        invoiceOverdue: string
        invoiceUnviewed: string
        proposalExpiring: string
        proposalExpired: string
        proposalStale: string
        contractUnsigned: string
        taskDue: string
        taskOverdue: string
      }
    }
    pipeline: {
      title: string
      description: string
      meterLabel: string
      openLeads: string
      winRate: string
      winRateHint: string
      winRateNone: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      stages: {
        new: string
        contacted: string
        qualified: string
        proposal_sent: string
        won: string
        lost: string
      }
    }
    detail: {
      title: string
      tabs: {
        due: string
        schedules: string
        clients: string
      }
    }
    schedules: {
      description: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      nameColumn: string
      clientColumn: string
      cadenceColumn: string
      nextRunColumn: string
      runsToday: string
      runsIn: string
      runsPending: string
      cadence: {
        weekly: string
        monthly: string
        quarterly: string
        yearly: string
      }
    }
    upcoming: {
      title: string
      description: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      numberColumn: string
      parentColumn: string
      dueColumn: string
      amountColumn: string
      noParent: string
      dueToday: string
      dueIn: string
    }
    topClients: {
      title: string
      emptyTitle: string
      emptyDescription: string
      emptyAction: string
      nameColumn: string
      revenueColumn: string
      shareColumn: string
      share: string
    }
    activity: {
      title: string
      description: string
      viewAll: string
      emptyTitle: string
      emptyDescription: string
    }
  }
  clients: {
    metadata: {
      list: string
      create: string
      detail: string
      edit: string
    }
    actions: {
      create: string
      edit: string
      delete: string
      view: string
    }
    fields: {
      name: string
      email: string
      phone: string
      currency: string
      locale: string
      taxId: string
      addressLine1: string
      addressLine2: string
      city: string
      state: string
      postalCode: string
      country: string
      notes: string
      website: string
      defaultHourlyRate: string
    }
    placeholders: {
      name: string
      email: string
      phone: string
      taxId: string
      addressLine1: string
      addressLine2: string
      city: string
      state: string
      postalCode: string
      website: string
      notes: string
      defaultHourlyRate: string
    }
    status: {
      active: string
      deleted: string
      all: string
    }
    health: {
      owing: string
      settled: string
      dormant: string
    }
    summary: {
      activeClients: string
      activeClientsHint: string
      owingClients: string
      owingClientsHint: string
      outstanding: string
      outstandingHint: string
      outstandingMultiCurrency: string
      newClients: string
      newClientsHint: string
      monthlyDelta: string
      last6Months: string
      trendNewLabel: string
      trendTotalLabel: string
      trendEmpty: string
      healthTitle: string
      healthHint: string
    }
    filters: {
      title: string
      description: string
      search: string
      searchPlaceholder: string
      status: string
      currency: string
      allCurrencies: string
      health: string
      allHealth: string
      reset: string
    }
    list: {
      title: string
      description: string
      tableTitle: string
      tableDescription: string
      count: string
      outstandingBalance: string
      joined: string
      healthColumn: string
      actions: string
      viewProfile: string
      copyEmail: string
      emailCopied: string
      bulkDelete: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      profileSection: string
      profileDescription: string
      localeDefault: string
      localeDescription: string
      addressSection: string
      addressDescription: string
      notesSection: string
      notesDescription: string
      saveCreate: string
      saveEdit: string
      created: string
      updated: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    forget: {
      title: string
      description: string
      warning: string
      exportPrompt: string
      confirmationLabel: string
      confirm: string
      forgotten: string
      survives: string
      blockedTitle: string
      blockedDescription: string
      errors: {
        confirmationMismatch: string
        failed: string
        signedContract: string
      }
    }
    detail: {
      profileTitle: string
      profileDescription: string
      balanceTitle: string
      balanceDescription: string
      computedBadge: string
      addressTitle: string
      addressDescription: string
      notesTitle: string
      notesDescription: string
      relatedTitle: string
      relatedDescription: string
      emptyValue: string
      backToClients: string
      since: string
      tabs: {
        overview: string
        financials: string
        projects: string
        activity: string
        contacts: string
        files: string
        details: string
      }
      quick: {
        email: string
        call: string
        website: string
      }
      outstandingLabel: string
      outstandingOwing: string
      outstandingSettled: string
      outstandingDormant: string
      atAGlance: string
      statInvoices: string
      statProjects: string
      statRecurring: string
      statInvoicesHint: string
      statProjectsHint: string
      statRecurringHint: string
      trendBilledLabel: string
      trendProjectsLabel: string
      trendRecurringLabel: string
      trendEmpty: string
      notesEmpty: string
      contactTitle: string
      contactDescription: string
      billingTitle: string
      billingDescription: string
      updatedLabel: string
      editDetails: string
      projectsEmptyTitle: string
      projectsEmptyDescription: string
    }
    related: {
      projects: string
      projectsCount: string
      invoices: string
      invoicesCount: string
      recurringInvoices: string
      recurringInvoicesCount: string
    }
    contacts: {
      title: string
      add: string
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      save: string
      created: string
      updated: string
      deleted: string
      promoted: string
      role: string
      rolePlaceholder: string
      namePlaceholder: string
      primaryBadge: string
      primaryToggle: string
      makePrimary: string
      actionsLabel: string
      recipientNote: string
      noPrimaryNote: string
      emptyTitle: string
      emptyDescription: string
      deleteTitle: string
      deleteDescription: string
      deleteConfirm: string
    }
    errors: {
      notFound: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
      contactNotFound: string
      contactUpdateFailed: string
      contactCreateFailed: string
      contactDeleteFailed: string
      contactPrimaryConflict: string
      invalidImageFileType: string
      imageUploadUrlFailed: string
      imageUpdateFailed: string
      portalLinkAlreadyRevoked: string
      portalLinkFailed: string
    }
    image: {
      label: string
      dropLabel: string
      help: string
      upload: string
      remove: string
      updated: string
      removed: string
      alt: string
    }
    portal: {
      title: string
      description: string
      offBadge: string
      offDescription: string
      enable: string
      rotate: string
      disable: string
      copyLink: string
      linkCopied: string
      enableTitle: string
      enableDescription: string
      rotateTitle: string
      rotateDescription: string
      disableTitle: string
      disableDescription: string
      enabled: string
      rotated: string
      disabled: string
    }
    public: {
      metadataTitle: string
      fromLabel: string
      intro: string
      contactLabel: string
      pager: {
        label: string
        page: string
        previous: string
        next: string
      }
      unavailable: {
        title: string
        description: string
      }
      validation: {
        tokenInvalid: string
      }
      invoices: {
        title: string
        description: string
        emptyTitle: string
        emptyDescription: string
        due: string
        noDueDate: string
        credited: string
        stillDue: string
        open: string
        outstanding: string
        nothingOutstanding: string
      }
      proposals: {
        title: string
        description: string
        emptyTitle: string
        emptyDescription: string
        validUntil: string
        noValidUntil: string
        open: string
      }
      contracts: {
        title: string
        description: string
        emptyTitle: string
        emptyDescription: string
        effectiveFrom: string
        noEffectiveFrom: string
      }
      projects: {
        title: string
        description: string
        emptyTitle: string
        emptyDescription: string
        between: string
        startedOn: string
        endsOn: string
        noDates: string
      }
    }
    validation: {
      nameRequired: string
      nameTooLong: string
      imageFilenameRequired: string
      imageContentTypeRequired: string
      imageSizeInvalid: string
      imageTooLarge: string
      emailInvalid: string
      emailTooLong: string
      textTooLong: string
      websiteInvalid: string
      currencyInvalid: string
      localeInvalid: string
      countryInvalid: string
      hourlyRateInvalid: string
      idInvalid: string
      contactNameRequired: string
      contactNameTooLong: string
      contactIdInvalid: string
    }
  }
  leads: {
    metadata: {
      list: string
      create: string
      detail: string
      edit: string
    }
    actions: {
      create: string
      edit: string
      delete: string
      convert: string
    }
    fields: {
      name: string
      firstName: string
      lastName: string
      company: string
      email: string
      phone: string
      source: string
      status: string
      notes: string
      lostReason: string
    }
    placeholders: {
      firstName: string
      lastName: string
      company: string
      email: string
      phone: string
      source: string
      notes: string
      lostReason: string
    }
    status: {
      new: string
      contacted: string
      qualified: string
      proposal_sent: string
      won: string
      lost: string
    }
    statusFilter: {
      active: string
      deleted: string
      all: string
    }
    summary: {
      total: string
      totalHint: string
      newThisMonthDelta: string
      open: string
      openHint: string
      won: string
      wonHint: string
      converted: string
      convertedHint: string
      trendTotalLabel: string
      trendNewLabel: string
      trendEmpty: string
    }
    filters: {
      title: string
      search: string
      searchPlaceholder: string
      status: string
      reset: string
    }
    list: {
      title: string
      description: string
      tableTitle: string
      count: string
      created: string
      actions: string
      viewLead: string
      copyEmail: string
      emailCopied: string
      bulkDelete: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      contactSection: string
      contactDescription: string
      pipelineSection: string
      pipelineDescription: string
      notesSection: string
      notesDescription: string
      saveCreate: string
      saveEdit: string
      created: string
      updated: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    detail: {
      backToLeads: string
      backToLead: string
      since: string
      quickEmail: string
      statusLabel: string
      contactTitle: string
      updatedLabel: string
      emptyValue: string
      statConverted: string
      convertedYes: string
      convertedNo: string
      activityTitle: string
      activityEmptyTitle: string
      activityEmpty: string
      convertTitle: string
      convertDescription: string
      convertedTitle: string
      convertedOn: string
      viewClient: string
      lostReasonTitle: string
      notesTitle: string
      notesEmpty: string
      editDetails: string
    }
    stage: {
      changed: string
      changeStatus: string
      lostTitle: string
      lostDescription: string
      markLost: string
    }
    convert: {
      title: string
      description: string
      clientName: string
      currency: string
      confirm: string
      converted: string
    }
    errors: {
      notFound: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
      convertFailed: string
      invalidTransition: string
      alreadyConverted: string
    }
    validation: {
      textTooLong: string
      emailRequired: string
      emailInvalid: string
      emailTooLong: string
      nameRequired: string
      lostReasonRequired: string
      idInvalid: string
      clientNameRequired: string
      currencyInvalid: string
    }
  }
  projects: {
    metadata: {
      list: string
      create: string
      detail: string
      edit: string
    }
    actions: {
      create: string
      edit: string
      delete: string
    }
    fields: {
      name: string
      client: string
      status: string
      budget: string
      hourlyRate: string
      startDate: string
      endDate: string
      description: string
      currency: string
    }
    placeholders: {
      name: string
      client: string
      amount: string
      description: string
    }
    status: {
      active: string
      on_hold: string
      completed: string
      cancelled: string
    }
    statusFilter: {
      active: string
      deleted: string
      all: string
    }
    summary: {
      total: string
      totalHint: string
      newThisMonthDelta: string
      active: string
      activeHint: string
      onHold: string
      onHoldHint: string
      completed: string
      completedHint: string
      trendTotalLabel: string
      trendNewLabel: string
      trendEmpty: string
    }
    filters: {
      title: string
      search: string
      searchPlaceholder: string
      status: string
      reset: string
    }
    list: {
      title: string
      description: string
      tableTitle: string
      count: string
      created: string
      actions: string
      viewProject: string
      bulkDelete: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      detailsSection: string
      detailsDescription: string
      budgetSection: string
      budgetDescription: string
      descriptionSection: string
      descriptionDescription: string
      saveCreate: string
      saveEdit: string
      created: string
      updated: string
      noClientsTitle: string
      noClientsDescription: string
      createClient: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    detail: {
      backToProjects: string
      backToProject: string
      since: string
      updatedLabel: string
      emptyValue: string
      overviewTitle: string
      activityTitle: string
      descriptionTitle: string
      descriptionEmpty: string
      editDetails: string
    }
    stage: {
      changed: string
      changeStatus: string
    }
    clientPanel: {
      title: string
      create: string
      emptyTitle: string
      emptyDescription: string
    }
    errors: {
      notFound: string
      clientNotFound: string
      clientChangeBlocked: string
      clientJustChanged: string
      currencyFixedByTime: string
      budgetInconvertible: string
      rateInconvertible: string
      taskRateInconvertible: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
      invalidTransition: string
    }
    validation: {
      amountInvalid: string
      dateInvalid: string
      descriptionTooLong: string
      clientRequired: string
      nameRequired: string
      nameTooLong: string
      endBeforeStart: string
      idInvalid: string
    }
  }
  tasks: {
    metadata: {
      board: string
    }
    board: {
      title: string
      description: string
      backToProject: string
      createButton: string
      count: string
      searchPlaceholder: string
      searchLabel: string
      priorityFilter: string
      clearFilters: string
    }
    view: {
      label: string
      kanban: string
      table: string
    }
    status: {
      backlog: string
      todo: string
      in_progress: string
      done: string
      cancelled: string
    }
    priority: {
      low: string
      normal: string
      high: string
      urgent: string
    }
    card: {
      actions: string
      changeStatus: string
      moveUp: string
      moveDown: string
      edit: string
      delete: string
      dragHandle: string
      dueLabel: string
      noDue: string
    }
    columns: {
      empty: string
      dropHint: string
    }
    quickAdd: {
      button: string
      placeholder: string
      submit: string
      cancel: string
    }
    dnd: {
      instructions: string
      onDragStart: string
      onDragOver: string
      onDragEnd: string
      onDragCancel: string
    }
    table: {
      titleColumn: string
      statusColumn: string
      priorityColumn: string
      dueColumn: string
      rateColumn: string
      actions: string
    }
    fields: {
      title: string
      description: string
      status: string
      priority: string
      dueDate: string
      hourlyRate: string
    }
    placeholders: {
      title: string
      description: string
      amount: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    empty: {
      title: string
      description: string
    }
    actions: {
      create: string
      edit: string
      delete: string
    }
    notifications: {
      created: string
      updated: string
      statusChanged: string
      reordered: string
    }
    validation: {
      titleRequired: string
      titleTooLong: string
      descriptionTooLong: string
      amountInvalid: string
      dateInvalid: string
      idInvalid: string
      projectRequired: string
      positionInvalid: string
    }
    errors: {
      notFound: string
      projectNotFound: string
      invalidTransition: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
    }
  }
  timeTracking: {
    metadata: {
      list: string
    }
    list: {
      title: string
      description: string
      tableTitle: string
      count: string
      actions: string
      edit: string
      bulkDelete: string
      bulkBill: string
      emptyTitle: string
      emptyDescription: string
      noProjectsDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    actions: {
      logManually: string
      delete: string
    }
    filters: {
      title: string
      search: string
      searchPlaceholder: string
      status: string
      reset: string
    }
    status: {
      active: string
      deleted: string
      all: string
    }
    fields: {
      project: string
      projectOption: string
      task: string
      noTask: string
      description: string
      startedAt: string
      endedAt: string
      duration: string
      billable: string
      billableHelp: string
      hourlyRate: string
      invoiced: string
      source: string
      amount: string
    }
    placeholders: {
      project: string
      description: string
      hourlyRate: string
    }
    billable: {
      billable: string
      nonBillable: string
    }
    invoiced: {
      unbilled: string
      invoiced: string
    }
    source: {
      timer: string
      manual: string
    }
    duration: {
      hoursMinutes: string
      withSeconds: string
    }
    timer: {
      idleTitle: string
      idleDescription: string
      runningTitle: string
      runningDescription: string
      running: string
      rateHint: string
      start: string
      stop: string
      started: string
      stopped: string
    }
    summary: {
      tracked: string
      trackedHint: string
      billable: string
      billableHint: string
      unbilled: string
      unbilledHint: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      created: string
      updated: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    validation: {
      projectRequired: string
      taskInvalid: string
      idInvalid: string
      amountInvalid: string
      descriptionTooLong: string
      dateTimeInvalid: string
      endBeforeStart: string
    }
    errors: {
      notFound: string
      projectNotFound: string
      taskNotFound: string
      taskProjectMismatch: string
      timerAlreadyRunning: string
      timerNotRunning: string
      timerRunning: string
      endBeforeStart: string
      inheritedRateInconvertible: string
      amountTooLarge: string
      timerTooLarge: string
      alreadyInvoiced: string
      updateFailed: string
      deleteFailed: string
    }
  }
  expenses: {
    metadata: {
      list: string
    }
    list: {
      title: string
      description: string
      tableTitle: string
      count: string
      actions: string
      edit: string
      bulkDelete: string
      bulkBill: string
      rebillsAt: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    actions: {
      create: string
      delete: string
      export: string
    }
    filters: {
      title: string
      search: string
      searchPlaceholder: string
      status: string
      reset: string
    }
    status: {
      active: string
      deleted: string
      all: string
    }
    fields: {
      spentAt: string
      category: string
      description: string
      amount: string
      currency: string
      project: string
      projectOption: string
      noProject: string
      client: string
      noClient: string
      clientFollowsProject: string
      rebillable: string
      rebillableHelp: string
      markupPercentage: string
      invoiced: string
      receipt: string
    }
    placeholders: {
      category: string
      description: string
      amount: string
      markupPercentage: string
    }
    categories: {
      travel: string
      accommodation: string
      meals: string
      software: string
      hardware: string
      subcontracting: string
      office: string
      marketing: string
      fees: string
      other: string
    }
    rebillable: {
      rebillable: string
      nonRebillable: string
    }
    invoiced: {
      unbilled: string
      invoiced: string
    }
    receipt: {
      none: string
      upload: string
      replace: string
      drop: string
      remove: string
      open: string
      help: string
    }
    summary: {
      total: string
      totalHint: string
      rebillable: string
      rebillableHint: string
      unbilled: string
      unbilledHint: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      created: string
      updated: string
    }
    delete: {
      title: string
      description: string
      confirm: string
      deleted: string
    }
    export: {
      exported: string
      columns: {
        spentAt: string
        category: string
        description: string
        project: string
        client: string
        amount: string
        currency: string
        rebillable: string
        markupPercentage: string
        rebillableAmount: string
        invoiced: string
        receipt: string
      }
    }
    validation: {
      idInvalid: string
      amountRequired: string
      amountInvalid: string
      currencyInvalid: string
      categoryRequired: string
      categoryTooLong: string
      descriptionRequired: string
      descriptionTooLong: string
      dateRequired: string
      dateInvalid: string
      projectInvalid: string
      clientInvalid: string
      markupInvalid: string
      markupRequiresRebillable: string
      receiptKeyInvalid: string
      receiptFilenameRequired: string
      receiptTypeInvalid: string
      receiptSizeInvalid: string
      receiptTooLarge: string
    }
    errors: {
      notFound: string
      projectNotFound: string
      clientNotFound: string
      clientProjectMismatch: string
      amountTooLarge: string
      alreadyInvoiced: string
      updateFailed: string
      deleteFailed: string
      exportFailed: string
      invalidFileType: string
      uploadUrlFailed: string
      uploadFailed: string
    }
  }
  proposals: {
    metadata: {
      list: string
      detail: string
      create: string
      edit: string
    }
    list: {
      title: string
      description: string
      backToProject: string
      createButton: string
      count: string
      searchPlaceholder: string
      searchLabel: string
      statusFilter: string
      clearFilters: string
    }
    overview: {
      title: string
      description: string
      tableTitle: string
      totalHint: string
      projectColumn: string
      clientColumn: string
      noProject: string
      noClient: string
      newProposal: string
      openProject: string
      browseProjects: string
      searchPlaceholder: string
      searchLabel: string
      filters: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    status: {
      draft: string
      sent: string
      accepted: string
      rejected: string
    }
    summary: {
      total: string
      totalHint: string
      draft: string
      draftHint: string
      awaiting: string
      awaitingHint: string
      accepted: string
      acceptedMultiCurrency: string
      acceptedValue: string
    }
    table: {
      numberColumn: string
      statusColumn: string
      validUntilColumn: string
      totalColumn: string
      createdColumn: string
      actions: string
      noValidUntil: string
    }
    fields: {
      number: string
      status: string
      project: string
      client: string
      template: string
      currency: string
      validUntil: string
      notes: string
      discountType: string
      discountPercentage: string
      discountAmount: string
    }
    lineItems: {
      title: string
      addButton: string
      removeButton: string
      moveUp: string
      moveDown: string
      descriptionColumn: string
      quantityColumn: string
      unitColumn: string
      unitPriceColumn: string
      discountColumn: string
      taxColumn: string
      totalColumn: string
      actionsColumn: string
      rowLabel: string
      empty: string
      noTaxRate: string
    }
    placeholders: {
      description: string
      unit: string
      amount: string
      quantity: string
      notes: string
      percentage: string
      search: string
    }
    discount: {
      none: string
      percentage: string
      fixed: string
    }
    totals: {
      subtotal: string
      discount: string
      tax: string
      total: string
    }
    template: {
      none: string
    }
    form: {
      backToList: string
      backToProposal: string
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      detailsSection: string
      detailsDescription: string
      lineItemsSection: string
      lineItemsDescription: string
      notesSection: string
      notesDescription: string
      parentSection: string
      parentDescription: string
      noProject: string
      noClient: string
    }
    detail: {
      backToList: string
      issuedAt: string
      notIssued: string
      viewsLabel: string
      viewCount: string
      lockedTitle: string
      lockedDescription: string
      notesTitle: string
      summaryTitle: string
      publicLinkTitle: string
      publicLinkDescription: string
      publicLinkHidden: string
      publicLinkRevoked: string
      publicLinkRevokedDescription: string
      rotateLink: string
      issueNewLink: string
      revokeLink: string
      rotateLinkTitle: string
      rotateLinkDescription: string
      rotateLinkConfirm: string
      revokeLinkTitle: string
      revokeLinkDescription: string
      revokeLinkConfirm: string
      linkRotated: string
      linkRevoked: string
      copyLink: string
      linkCopied: string
    }
    send: {
      title: string
      description: string
      confirm: string
    }
    delete: {
      title: string
      description: string
      confirm: string
    }
    empty: {
      title: string
      description: string
    }
    actions: {
      create: string
      edit: string
      send: string
      delete: string
      view: string
      rowActions: string
    }
    notifications: {
      created: string
      updated: string
      sent: string
      deleted: string
    }
    validation: {
      descriptionRequired: string
      descriptionTooLong: string
      quantityInvalid: string
      unitPriceInvalid: string
      amountInvalid: string
      amountRequired: string
      percentageInvalid: string
      dateInvalid: string
      idInvalid: string
      projectRequired: string
      parentRequired: string
      parentInvalid: string
      lineItemsRequired: string
      notesTooLong: string
      unitTooLong: string
      currencyInvalid: string
      taxRateInvalid: string
      discountAmountRequired: string
      discountPercentageRequired: string
    }
    public: {
      metadataTitle: string
      fromLabel: string
      preparedFor: string
      unavailable: {
        title: string
        description: string
      }
      summary: {
        title: string
        issuedAt: string
        validUntil: string
        noValidUntil: string
      }
      respond: {
        title: string
        description: string
        accept: string
        reject: string
        back: string
        resend: string
      }
      identity: {
        acceptTitle: string
        acceptDescription: string
        rejectTitle: string
        rejectDescription: string
        emailLabel: string
        emailPlaceholder: string
        reasonLabel: string
        reasonPlaceholder: string
        submit: string
      }
      code: {
        title: string
        description: string
        label: string
        submit: string
      }
      outcome: {
        acceptedTitle: string
        acceptedDescription: string
        rejectedTitle: string
        rejectedDescription: string
        reasonLabel: string
        respondedAt: string
      }
      email: {
        subject: string
        body: string
      }
      validation: {
        action: string
        tokenInvalid: string
        emailInvalid: string
        codeInvalid: string
        reasonRequired: string
        reasonTooLong: string
      }
      errors: {
        unavailable: string
        alreadyResponded: string
        requestFailed: string
        emailFailed: string
        responseFailed: string
        codeInvalid: string
        codeExpired: string
        codeConsumed: string
        codeAttemptsExhausted: string
        rateLimited: string
      }
    }
    errors: {
      notFound: string
      projectNotFound: string
      clientNotFound: string
      clientProjectMismatch: string
      notDraft: string
      invalidTransition: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
      amountTooLarge: string
      sendFailed: string
      publicLinkNotIssued: string
      publicLinkAlreadyRevoked: string
      publicLinkFailed: string
    }
  }
  contracts: {
    metadata: {
      list: string
      detail: string
      create: string
      edit: string
    }
    title: string
    subtitle: string
    actions: {
      create: string
      createFromProposal: string
      edit: string
      send: string
      terminate: string
      delete: string
      view: string
      rowActions: string
    }
    fields: {
      number: string
      title: string
      status: string
      parent: string
      project: string
      client: string
      template: string
      effectiveFrom: string
      effectiveUntil: string
      issuedAt: string
      terminatedAt: string
      terminationReason: string
    }
    status: {
      draft: string
      sent: string
      signed: string
      expired: string
      terminated: string
    }
    summary: {
      total: string
      totalHint: string
      draft: string
      draftHint: string
      sent: string
      sentHint: string
      signed: string
      signedHint: string
    }
    table: {
      numberColumn: string
      titleColumn: string
      parentColumn: string
      statusColumn: string
      effectiveColumn: string
      createdColumn: string
      actions: string
      noParent: string
      noEffectiveRange: string
    }
    filters: {
      count: string
      searchPlaceholder: string
      searchLabel: string
      statusFilter: string
      allStatuses: string
      clearFilters: string
    }
    empty: {
      title: string
      description: string
      noMatchTitle: string
      noMatchDescription: string
    }
    form: {
      backToList: string
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      detailsSection: string
      detailsDescription: string
      parentSection: string
      parentDescription: string
      contentSection: string
      contentDescription: string
      noProject: string
      noClient: string
      noTemplate: string
      blockCount: string
      blocksEmpty: string
    }
    detail: {
      backToList: string
      issuedAt: string
      notIssued: string
      effectiveWindow: string
      openParent: string
      lockedTitle: string
      lockedDescription: string
      contentTitle: string
      summaryTitle: string
      terminationTitle: string
      publicLinkTitle: string
      publicLinkDescription: string
      publicLinkHidden: string
      publicLinkRevoked: string
      publicLinkRevokedDescription: string
      rotateLink: string
      issueNewLink: string
      revokeLink: string
      rotateLinkTitle: string
      rotateLinkDescription: string
      rotateLinkConfirm: string
      revokeLinkTitle: string
      revokeLinkDescription: string
      revokeLinkConfirm: string
      linkRotated: string
      linkRevoked: string
      copyLink: string
      linkCopied: string
    }
    dialogs: {
      send: {
        title: string
        description: string
        confirm: string
      }
      terminate: {
        title: string
        description: string
        confirm: string
        reasonLabel: string
        reasonPlaceholder: string
      }
      delete: {
        title: string
        description: string
        confirm: string
      }
    }
    notifications: {
      created: string
      updated: string
      sent: string
      terminated: string
      deleted: string
    }
    pdfSignature: {
      title: string
      signerName: string
      signerEmail: string
      signedAt: string
      ipAddress: string
    }
    public: {
      metadataTitle: string
      fromLabel: string
      preparedFor: string
      unavailable: {
        title: string
        description: string
      }
      document: {
        title: string
        frameTitle: string
        empty: string
      }
      summary: {
        title: string
        issuedAt: string
        effectiveFrom: string
        effectiveUntil: string
        none: string
      }
      sign: {
        title: string
        description: string
        nameLabel: string
        namePlaceholder: string
        emailLabel: string
        emailPlaceholder: string
        consentLabel: string
        submit: string
      }
      consent: {
        text: string
      }
      signed: {
        title: string
        description: string
        signedAt: string
      }
      validation: {
        tokenInvalid: string
        nameRequired: string
        nameTooLong: string
        emailInvalid: string
        consentRequired: string
      }
      errors: {
        unavailable: string
        alreadySigned: string
        signFailed: string
        requestFailed: string
        rateLimited: string
      }
    }
    validation: {
      idInvalid: string
      proposalIdInvalid: string
      titleRequired: string
      parentRequired: string
      effectiveRangeInvalid: string
      terminationReasonRequired: string
      blocksRequired: string
    }
    errors: {
      notFound: string
      notDraft: string
      invalidTransition: string
      parentNotFound: string
      clientProjectMismatch: string
      proposalNotConvertible: string
      proposalAlreadyConverted: string
      createFailed: string
      updateFailed: string
      sendFailed: string
      terminateFailed: string
      deleteFailed: string
      publicLinkNotIssued: string
      publicLinkAlreadyRevoked: string
      publicLinkFailed: string
    }
  }
  documentEmails: {
    invoiceSent: {
      subject: string
      body: string
    }
    proposalSent: {
      subject: string
      body: string
    }
    contractSent: {
      subject: string
      body: string
    }
    paymentReceipt: {
      subject: string
      body: string
    }
    recurringGenerated: {
      subject: string
      body: string
    }
  }
  invoices: {
    metadata: {
      list: string
      detail: string
      create: string
      edit: string
    }
    reminders: {
      subjectBefore: string
      subjectAfter: string
      bodyBefore: string
      bodyAfter: string
      lateFeeNotice: string
    }
    list: {
      title: string
      description: string
      backToProject: string
      createButton: string
      moreActions: string
      count: string
      clearFilters: string
    }
    overview: {
      title: string
      description: string
      tableTitle: string
      totalHint: string
      parentColumn: string
      clientColumn: string
      outstandingColumn: string
      noParent: string
      noClient: string
      openProject: string
      openClient: string
      browseProjects: string
      searchPlaceholder: string
      searchLabel: string
      filters: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    status: {
      draft: string
      sent: string
      paid: string
      overdue: string
      partially_paid: string
    }
    summary: {
      total: string
      totalHint: string
      draft: string
      draftHint: string
      overdue: string
      overdueHint: string
      outstanding: string
      outstandingHint: string
      outstandingMultiCurrency: string
    }
    table: {
      numberColumn: string
      statusColumn: string
      issueDateColumn: string
      dueDateColumn: string
      totalColumn: string
      notIssued: string
      noDueDate: string
    }
    clientPanel: {
      title: string
      outstandingColumn: string
      emptyTitle: string
      emptyDescription: string
    }
    fields: {
      currency: string
      template: string
      issueDate: string
      dueDate: string
      notes: string
      discountType: string
      discountPercentage: string
      discountAmount: string
    }
    lineItems: {
      title: string
      addButton: string
      removeButton: string
      descriptionColumn: string
      quantityColumn: string
      unitColumn: string
      unitPriceColumn: string
      discountColumn: string
      taxColumn: string
      totalColumn: string
      rowLabel: string
      empty: string
      noTaxRate: string
    }
    placeholders: {
      description: string
      unit: string
      amount: string
      quantity: string
      notes: string
      percentage: string
    }
    discount: {
      none: string
      percentage: string
      fixed: string
    }
    totals: {
      subtotal: string
      discount: string
      tax: string
      lateFee: string
      total: string
      amountPaid: string
      outstanding: string
      credited: string
      effectiveReceivable: string
    }
    template: {
      none: string
    }
    form: {
      backToList: string
      backToInvoice: string
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      detailsSection: string
      detailsDescription: string
      lineItemsSection: string
      lineItemsDescription: string
      notesSection: string
      notesDescription: string
    }
    detail: {
      backToList: string
      notIssued: string
      paidAt: string
      notPaid: string
      viewsLabel: string
      viewCount: string
      lockedTitle: string
      lockedDescription: string
      notesTitle: string
      summaryTitle: string
      lateFeeTitle: string
      lateFeeDescription: string
      lateFeeWaived: string
      lateFeeChargedOn: string
      lateFeePercentagePolicy: string
      lateFeeFixedPolicy: string
      lateFeeUnknownPolicy: string
      lateFeeNotOnDocumentTitle: string
      lateFeeNotOnDocumentDescription: string
      lateFeeAdjust: string
      lateFeeWaive: string
      lateFeeDialogTitle: string
      lateFeeDialogDescription: string
      lateFeeAmountLabel: string
      lateFeeSave: string
      publicLinkTitle: string
      publicLinkDescription: string
      publicLinkHidden: string
      publicLinkRevoked: string
      publicLinkRevokedDescription: string
      rotateLink: string
      issueNewLink: string
      revokeLink: string
      rotateLinkTitle: string
      rotateLinkDescription: string
      rotateLinkConfirm: string
      revokeLinkTitle: string
      revokeLinkDescription: string
      revokeLinkConfirm: string
      linkRotated: string
      linkRevoked: string
      copyLink: string
      linkCopied: string
    }
    send: {
      title: string
      description: string
      confirm: string
    }
    markPaid: {
      title: string
      description: string
      confirm: string
    }
    convert: {
      title: string
      description: string
      proposalLabel: string
      proposalPlaceholder: string
      proposalOption: string
      confirm: string
      empty: string
    }
    delete: {
      title: string
      description: string
      confirm: string
    }
    empty: {
      title: string
      description: string
    }
    actions: {
      create: string
      edit: string
      send: string
      markPaid: string
      delete: string
      view: string
      rowActions: string
      convertProposal: string
    }
    notifications: {
      created: string
      updated: string
      sent: string
      markedPaid: string
      deleted: string
      converted: string
      lateFeeUpdated: string
    }
    validation: {
      descriptionRequired: string
      descriptionTooLong: string
      quantityInvalid: string
      unitPriceInvalid: string
      amountInvalid: string
      amountRequired: string
      percentageInvalid: string
      dateInvalid: string
      dueDateBeforeIssueDate: string
      idInvalid: string
      proposalIdInvalid: string
      projectRequired: string
      lineItemsRequired: string
      notesTooLong: string
      unitTooLong: string
      currencyInvalid: string
      taxRateInvalid: string
      discountAmountRequired: string
      discountPercentageRequired: string
      billableSelectionRequired: string
      billableGroupingInvalid: string
      billableTargetInvalid: string
      lateFeeInvalid: string
    }
    public: {
      metadataTitle: string
      fromLabel: string
      preparedFor: string
      unavailable: {
        title: string
        description: string
      }
      summary: {
        title: string
        issueDate: string
        dueDate: string
        paidAt: string
        noDate: string
        creditNote: string
      }
      payment: {
        title: string
        description: string
        settledTitle: string
        settledDescription: string
        settledNote: string
        amountDue: string
        amountSettled: string
        bankTitle: string
        bankName: string
        iban: string
        reference: string
        cardTitle: string
        cardButton: string
        cardStarting: string
        cardUnavailable: string
        lineItemName: string
        unavailable: string
        startFailed: string
        rateLimited: string
        noMethods: string
      }
      paid: {
        settledTitle: string
        settledDescription: string
        pendingTitle: string
        pendingDescription: string
        pendingNote: string
        invoiceLabel: string
        amountOutstanding: string
        backToInvoice: string
      }
      validation: {
        tokenInvalid: string
      }
    }
    billable: {
      title: string
      description: string
      trigger: string
      groupingLabel: string
      groupingEntry: string
      groupingTask: string
      groupingProject: string
      targetLabel: string
      targetNew: string
      previewTitle: string
      previewEmpty: string
      previewLines: string
      previewTotal: string
      previewExcluded: string
      hourUnit: string
      markupSuffix: string
      submit: string
      billed: string
    }
    errors: {
      notFound: string
      projectNotFound: string
      notDraft: string
      invalidTransition: string
      createFailed: string
      updateFailed: string
      sendFailed: string
      markPaidFailed: string
      deleteFailed: string
      amountTooLarge: string
      proposalNotConvertible: string
      proposalAlreadyConverted: string
      proposalHasNoLineItems: string
      billableCurrencyMismatch: string
      billableClientMismatch: string
      billableClientJustChanged: string
      billableNothingToBill: string
      billableAlreadyInvoiced: string
      billableTargetNotEditable: string
      billableFailed: string
      publicLinkNotIssued: string
      publicLinkAlreadyRevoked: string
      publicLinkFailed: string
      lateFeeNotCharged: string
      lateFeeBelowPaid: string
      lateFeeTooLarge: string
      lateFeeUpdateFailed: string
    }
  }
  creditNotes: {
    metadata: {
      list: string
      detail: string
      create: string
    }
    overview: {
      title: string
      description: string
      tableTitle: string
      count: string
      numberColumn: string
      invoiceColumn: string
      clientColumn: string
      issuedColumn: string
      totalColumn: string
      rowActions: string
      noClient: string
      openInvoice: string
      openClient: string
      browseInvoices: string
      searchPlaceholder: string
      searchLabel: string
      filters: string
      clearFilters: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
    }
    summary: {
      total: string
      totalHint: string
      credited: string
      creditedHint: string
      creditedMultiCurrency: string
      invoicesCredited: string
      invoicesCreditedHint: string
      average: string
      averageHint: string
    }
    card: {
      title: string
      description: string
      issuedOn: string
    }
    empty: {
      title: string
      description: string
      lockedDescription: string
    }
    actions: {
      create: string
      view: string
      delete: string
      backToInvoice: string
      backToList: string
    }
    fields: {
      reason: string
      invoice: string
      client: string
      issuedAt: string
    }
    placeholders: {
      reason: string
      description: string
      quantity: string
      unit: string
      amount: string
      percentage: string
    }
    form: {
      createTitle: string
      createDescription: string
      creditingInvoice: string
      lineItemsSection: string
      lineItemsDescription: string
      reasonSection: string
      reasonDescription: string
      saveCreate: string
    }
    lineItems: {
      empty: string
      addButton: string
      removeButton: string
      rowLabel: string
      tableTitle: string
      descriptionColumn: string
      quantityColumn: string
      unitPriceColumn: string
      taxColumn: string
      totalColumn: string
      unitColumn: string
      discountColumn: string
      noTaxRate: string
    }
    discount: {
      none: string
      percentage: string
      fixed: string
    }
    totals: {
      subtotal: string
      tax: string
      total: string
      invoiceTotal: string
      alreadyCredited: string
      outstanding: string
    }
    detail: {
      summaryTitle: string
      reasonTitle: string
      noReason: string
    }
    delete: {
      title: string
      description: string
      confirm: string
    }
    notifications: {
      created: string
      deleted: string
    }
    validation: {
      descriptionRequired: string
      descriptionTooLong: string
      unitTooLong: string
      quantityInvalid: string
      unitPriceInvalid: string
      amountRequired: string
      amountInvalid: string
      percentageInvalid: string
      discountPercentageRequired: string
      discountAmountRequired: string
      reasonTooLong: string
      lineItemsRequired: string
      taxRateInvalid: string
      invoiceIdInvalid: string
      idInvalid: string
    }
    errors: {
      notFound: string
      invoiceNotFound: string
      invoiceNotIssued: string
      totalNotPositive: string
      amountTooLarge: string
      settingsMissing: string
      createFailed: string
      deleteFailed: string
    }
    routeError: {
      title: string
      description: string
    }
  }
  recurringInvoices: {
    metadata: {
      list: string
      detail: string
      create: string
      edit: string
    }
    list: {
      title: string
      description: string
      createButton: string
      searchPlaceholder: string
      moreActions: string
      columns: {
        name: string
        client: string
        project: string
        cadence: string
        nextRun: string
        status: string
        occurrences: string
      }
      empty: {
        title: string
        description: string
        action: string
      }
    }
    filters: {
      status: string
      cadence: string
      client: string
      clear: string
    }
    status: {
      active: string
      paused: string
      completed: string
      cancelled: string
    }
    cadence: {
      weekly: string
      monthly: string
      quarterly: string
      yearly: string
    }
    fields: {
      name: string
      client: string
      project: string
      template: string
      cadence: string
      cadenceDay: string
      nextRunAt: string
      endCondition: string
      endAfterCount: string
      endByDate: string
      autoSend: string
      currency: string
      includedHours: string
      overageRate: string
      notes: string
      lineItems: string
    }
    fieldHints: {
      cadenceDayWeekly: string
      cadenceDayMonthly: string
      autoSend: string
      includedHours: string
      overageRate: string
    }
    endCondition: {
      never: string
      after_count: string
      by_date: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      sections: {
        details: string
        schedule: string
        retainer: string
        lineItems: string
        notes: string
      }
      addLineItem: string
      removeLineItem: string
      submitCreate: string
      submitEdit: string
      cancel: string
      retainerToggle: string
      retainerDescription: string
    }
    detail: {
      title: string
      scheduleSummary: string
      nextRun: string
      lastRun: string
      occurrences: string
      endCondition: string
      retainer: string
      retainerNone: string
      generatedInvoices: string
      generatedInvoicesEmpty: string
      noProject: string
    }
    dialogs: {
      pause: {
        title: string
        description: string
        confirm: string
      }
      resume: {
        title: string
        description: string
        confirm: string
      }
      cancel: {
        title: string
        description: string
        confirm: string
      }
      delete: {
        title: string
        description: string
        confirm: string
      }
    }
    toasts: {
      created: string
      updated: string
      paused: string
      resumed: string
      cancelled: string
      deleted: string
    }
    validation: {
      nameRequired: string
      nameTooLong: string
      clientRequired: string
      referenceInvalid: string
      cadenceDayInvalid: string
      cadenceDayOutOfRange: string
      nextRunRequired: string
      dateInvalid: string
      occurrenceCountRequired: string
      occurrenceCountInvalid: string
      endDateRequired: string
      endDateBeforeNextRun: string
      currencyInvalid: string
      includedHoursInvalid: string
      retainerIncomplete: string
      notesTooLong: string
      lineItemsRequired: string
      descriptionRequired: string
      descriptionTooLong: string
      unitTooLong: string
      quantityInvalid: string
      unitPriceInvalid: string
      amountRequired: string
      amountInvalid: string
      percentageInvalid: string
      discountPercentageRequired: string
      discountAmountRequired: string
    }
    overage: {
      lineDescription: string
      lineUnit: string
    }
    errors: {
      notFound: string
      clientNotFound: string
      projectNotFound: string
      taxRateInvalid: string
      invalidTransition: string
      terminal: string
      createFailed: string
      updateFailed: string
      deleteFailed: string
    }
    routeError: {
      title: string
      description: string
    }
  }
  payments: {
    method: {
      bank_transfer: string
      stripe: string
      cash: string
      other: string
    }
    list: {
      title: string
      description: string
      rowActions: string
    }
    actions: {
      record: string
      edit: string
      delete: string
    }
    empty: {
      title: string
      description: string
      draftDescription: string
    }
    totals: {
      recorded: string
      outstanding: string
    }
    fields: {
      amount: string
      paidAt: string
      method: string
      reference: string
      notes: string
    }
    placeholders: {
      amount: string
      reference: string
      notes: string
    }
    form: {
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      recorded: string
      updated: string
    }
    delete: {
      title: string
      description: string
      confirm: string
    }
    notifications: {
      deleted: string
    }
    validation: {
      amountRequired: string
      amountInvalid: string
      amountPositive: string
      dateInvalid: string
      referenceTooLong: string
      notesTooLong: string
      invoiceIdInvalid: string
      idInvalid: string
    }
    errors: {
      notFound: string
      invoiceNotFound: string
      invoiceNotIssued: string
      currencyMismatch: string
      overpayment: string
      providerOwned: string
      alreadySettled: string
      recordFailed: string
      updateFailed: string
      deleteFailed: string
    }
    webhook: {
      rateLimited: string
      rejected: string
    }
  }
  activity: {
    metadata: {
      feed: string
    }
    feed: {
      title: string
      description: string
      unread: string
      unreadBadge: string
      allRead: string
      markAllRead: string
      markRead: string
      open: string
      deletedBadge: string
      openInTrash: string
      purgedBadge: string
      delete: string
      deleteTitle: string
      deleteDescription: string
      emptyTitle: string
      emptyDescription: string
      noMatchTitle: string
      noMatchDescription: string
      pagination: string
      previous: string
      next: string
    }
    filters: {
      entityType: string
      allEntityTypes: string
      unreadOnly: string
      reset: string
    }
    timeline: {
      emptyTitle: string
      emptyDescription: string
    }
    entityTypes: {
      client: string
      lead: string
      project: string
      proposal: string
      invoice: string
      contract: string
      creditNote: string
      recurringInvoice: string
      timeEntry: string
      expense: string
      payment: string
    }
    messages: {
      clientCreated: string
      leadConverted: string
      projectCreated: string
      projectStatusChanged: string
      proposalSent: string
      proposalAccepted: string
      proposalRejected: string
      contractSigned: string
      invoiceSent: string
      invoicePaid: string
      invoiceOverdue: string
      invoiceLateFeeApplied: string
      invoiceGenerated: string
      retainerPoolExhausted: string
      creditNoteIssued: string
      paymentReceived: string
      timeLogged: string
      expenseCreated: string
    }
    success: {
      markedRead: string
      markedAllRead: string
      deleted: string
    }
    errors: {
      notFound: string
      markReadFailed: string
      deleteFailed: string
      idInvalid: string
    }
  }
  reports: {
    metadata: {
      list: string
    }
    actions: {
      export: string
      exportPdf: string
    }
    kinds: {
      revenueByClient: {
        title: string
        description: string
      }
      revenueByProject: {
        title: string
        description: string
      }
      revenueByMonth: {
        title: string
        description: string
      }
      revenueByTaxRate: {
        title: string
        description: string
      }
      timeByProject: {
        title: string
        description: string
      }
      expensesByCategory: {
        title: string
        description: string
      }
      taxSummary: {
        title: string
        description: string
      }
    }
    filters: {
      title: string
      report: string
      from: string
      to: string
      reset: string
      client: string
      allClients: string
      project: string
      allProjects: string
      taxRate: string
      allTaxRates: string
      projectOption: string
      taxRateOption: string
    }
    dimensions: {
      client: string
      project: string
      month: string
      taxRate: string
      category: string
    }
    columns: {
      invoiceCount: string
      invoiced: string
      credited: string
      netRevenue: string
      paid: string
      outstanding: string
      netTaxable: string
      netTax: string
      netGross: string
      entryCount: string
      hours: string
      billableValue: string
      expenseCount: string
      amount: string
      rebillableAmount: string
      taxableBase: string
      taxAmount: string
      creditedTaxable: string
      creditedTax: string
      netTaxDue: string
    }
    rows: {
      noClient: string
      noProject: string
      noTaxRate: string
      percentage: string
    }
    table: {
      currency: string
      rowCount: string
    }
    summary: {
      hint: string
    }
    time: {
      billable: string
      nonBillable: string
    }
    document: {
      generatedAt: string
      rows: string
      dateRange: string
      rangeAll: string
      rangeBetween: string
      rangeFrom: string
      rangeUntil: string
      empty: string
      page: string
    }
    export: {
      exported: string
      pdfRequested: string
      pdfPending: string
      pdfReady: string
      failures: {
        renderFailed: string
        storageFailed: string
      }
      columns: {
        detail: string
        currency: string
        total: string
      }
    }
    empty: {
      title: string
      description: string
      filteredTitle: string
      filteredDescription: string
    }
    errors: {
      exportFailed: string
      pdfExportFailed: string
    }
  }
  templates: {
    metadataTitle: string
    title: string
    description: string
    list: {
      tableTitle: string
      count: string
      actions: string
      updatedColumn: string
      noMatchTitle: string
      noMatchDescription: string
    }
    summary: {
      total: string
      totalHint: string
      customDelta: string
      documents: string
      documentsHint: string
      emails: string
      emailsHint: string
      otherEmails: string
      defaults: string
      defaultsValue: string
      defaultsHint: string
      defaultsMissingHint: string
      defaultsContractMissingHint: string
      defaultsCovered: string
      defaultsMissing: string
      breakdownEmpty: string
    }
    filters: {
      title: string
      search: string
      searchPlaceholder: string
      origin: string
      reset: string
    }
    origin: {
      all: string
      custom: string
      system: string
    }
    preview: {
      frameTitle: string
      empty: string
    }
    types: {
      invoice: string
      proposal: string
      contract: string
      credit_note: string
      email_invoice_send: string
      email_proposal_send: string
      email_contract_send: string
      email_payment_receipt: string
      email_overdue_reminder: string
      email_recurring_generated: string
    }
    actions: {
      create: string
      edit: string
      preview: string
      duplicate: string
      delete: string
      setDefault: string
      backToList: string
    }
    badges: {
      default: string
      system: string
    }
    empty: {
      title: string
      description: string
    }
    form: {
      createTitle: string
      createDescription: string
      saveCreate: string
      created: string
    }
    delete: {
      description: string
    }
    fields: {
      name: string
      namePlaceholder: string
      type: string
      typePlaceholder: string
      subject: string
      subjectPlaceholder: string
    }
    blocks: {
      text: string
      image: string
      table: string
      frame: string
      group: string
      shape: string
      shapeVariant: {
        rectangle: string
        ellipse: string
        line: string
      }
    }
    editor: {
      previewTab: string
      previewTitle: string
      previewEmpty: string
      emptyCanvasTitle: string
      emptyCanvasDescription: string
      save: string
      unsaved: string
      selectBlock: string
      duplicateBlock: string
      removeBlock: string
      moveUp: string
      moveDown: string
      moveLeft: string
      moveRight: string
      hideBlock: string
      showBlock: string
      lockBlock: string
      unlockBlock: string
      bringToFront: string
      bringForward: string
      sendBackward: string
      sendToBack: string
      layersTitle: string
      layersEmpty: string
      pageLayer: string
      renameBlock: string
      layerDragHandle: string
      layerMoved: string
      layerReparented: string
      groupCreated: string
      frameCreated: string
      ungroupedBlocks: string
      duplicated: string
      pasted: string
      broughtToFront: string
      broughtForward: string
      sentBackward: string
      sentToBack: string
      zoomIn: string
      zoomOut: string
      zoomFit: string
      fullscreen: string
      exitFullscreen: string
      showGrid: string
      undo: string
      redo: string
      renameTemplate: string
      toolSelect: string
      toolPan: string
      insertMenu: string
      statusNoSelection: string
      statusSize: string
      statusPosition: string
      gridSize: string
      sectionLayout: string
      sectionSpacing: string
      sectionAppearance: string
      sectionTypography: string
      sectionContent: string
      sizeWidth: string
      sizeHeight: string
      positionX: string
      positionY: string
      paddingAll: string
      paddingTop: string
      paddingRight: string
      paddingBottom: string
      paddingLeft: string
      backgroundColor: string
      backgroundNone: string
      backgroundSolid: string
      borderWidth: string
      borderColor: string
      borderRadius: string
      fontFamily: string
      fontSize: string
      fontWeight: string
      textColor: string
      textAlign: string
      alignLeft: string
      alignCenter: string
      alignRight: string
      lineHeight: string
      weight300: string
      weight400: string
      weight500: string
      weight600: string
      weight700: string
      pageDefault: string
      richText: string
      imageAlt: string
      imageSource: string
      imageSourceUpload: string
      imageSourceBusinessLogo: string
      businessLogoMissing: string
      uploadImage: string
      replaceImage: string
      dropImage: string
      imageEmpty: string
      tableSource: string
      tableSourceManual: string
      tableSourceLineItems: string
      tableBinding: string
      tableHeaderPlaceholder: string
      tableCellPlaceholder: string
      tableAddColumn: string
      tableRemoveColumn: string
      tableAddRow: string
      tableRemoveRow: string
      frameClip: string
      frameChildMoveUp: string
      frameChildMoveDown: string
      shapeVariant: string
      resizeHandle: string
      rotateHandle: string
      rotationBadge: string
      rotation: string
      mixedValue: string
      multiSelectionTitle: string
      ungroup: string
      sectionConstraints: string
      constraintHorizontal: string
      constraintVertical: string
      constraintStart: string
      constraintEnd: string
      constraintCenter: string
      constraintStretch: string
      constraintScale: string
      contextMenu: {
        copy: string
        paste: string
        pasteHere: string
        groupSelection: string
        wrapInFrame: string
        selectLayerUnderCursor: string
        copyStyle: string
        pasteStyle: string
      }
      gesture: {
        instructions: string
        start: string
        move: string
        resize: string
        rotate: string
        end: string
        cancel: string
      }
      textEdit: {
        enter: string
        exit: string
        editingLabel: string
        mergeVariableSuggestionsLabel: string
      }
      selection: {
        marquee: string
        marqueeCancel: string
      }
    }
    pageSettings: {
      title: string
      description: string
      margins: string
      marginTop: string
      marginRight: string
      marginBottom: string
      marginLeft: string
      fontFamily: string
      baseFontSize: string
      fonts: {
        sans: string
        serif: string
        mono: string
      }
    }
    mergeVariables: {
      title: string
      insertVariable: string
      searchPlaceholder: string
      noResults: string
      labels: {
        clientName: string
        clientEmail: string
        clientPhone: string
        clientWebsite: string
        clientTaxId: string
        clientAddressLine1: string
        clientAddressLine2: string
        clientCity: string
        clientState: string
        clientPostalCode: string
        clientCountry: string
        clientCurrency: string
        businessName: string
        businessEmail: string
        businessPhone: string
        businessWebsite: string
        businessTaxId: string
        businessAddressLine1: string
        businessAddressLine2: string
        businessCity: string
        businessState: string
        businessPostalCode: string
        businessCountry: string
        paymentIban: string
        paymentBankName: string
        paymentInstructions: string
        paymentTermsDays: string
        invoiceNumber: string
        invoiceStatus: string
        invoiceCurrency: string
        invoiceSubtotal: string
        invoiceDiscount: string
        invoiceTax: string
        invoiceTotal: string
        invoiceAmountPaid: string
        invoiceCredited: string
        invoiceAmountDue: string
        invoiceIssueDate: string
        invoiceDueDate: string
        invoicePaidAt: string
        invoiceNotes: string
        invoiceLateFee: string
        invoiceExchangeRate: string
        proposalNumber: string
        proposalStatus: string
        proposalCurrency: string
        proposalSubtotal: string
        proposalDiscount: string
        proposalTax: string
        proposalTotal: string
        proposalValidUntil: string
        proposalNotes: string
        proposalIssueDate: string
        contractNumber: string
        contractTitle: string
        contractStatus: string
        contractEffectiveFrom: string
        contractEffectiveUntil: string
        contractIssuedAt: string
        contractTerminationReason: string
        creditNoteNumber: string
        creditNoteReason: string
        creditNoteCurrency: string
        creditNoteSubtotal: string
        creditNoteTax: string
        creditNoteTotal: string
        creditNoteIssueDate: string
        creditNoteInvoiceNumber: string
        lineItemDescription: string
        lineItemUnit: string
        lineItemQuantity: string
        lineItemUnitPrice: string
        lineItemDiscount: string
        lineItemTaxPercentage: string
        lineItemSubtotal: string
        lineItemTaxAmount: string
        lineItemTotal: string
      }
    }
    builtInLayout: {
      invoiceTitle: string
      proposalTitle: string
      creditNoteTitle: string
      billTo: string
      preparedFor: string
      issueDate: string
      dueDate: string
      validUntil: string
      issued: string
      correctsInvoice: string
      amountDue: string
      proposalTotal: string
      creditTotal: string
      description: string
      quantity: string
      unitPrice: string
      tax: string
      amount: string
      subtotal: string
      discount: string
      lateFee: string
      total: string
      amountPaid: string
      credited: string
      payment: string
      bank: string
      iban: string
      notes: string
      reason: string
    }
    validation: {
      nameRequired: string
      nameTooLong: string
      blockNameTooLong: string
      typeInvalid: string
      idInvalid: string
      subjectTooLong: string
      textTooLong: string
      imageAltTooLong: string
      imageUploadInvalid: string
      imageUploadMissing: string
      imageUploadFailed: string
      imageObjectKeyRequired: string
      imageFilenameRequired: string
      imageContentTypeRequired: string
      imageSizeInvalid: string
      imageTooLarge: string
      imageInvalidFileType: string
      imageUploadUrlFailed: string
      layoutInvalid: string
      sizeInvalid: string
      colorInvalid: string
      styleInvalid: string
      marginInvalid: string
      fontSizeInvalid: string
      tableHeaderTooLong: string
      tableCellTooLong: string
      tableInvalid: string
      blocksOverlap: string
      blocksOutOfBounds: string
      collectionUnavailable: string
      unknownMergeVariable: string
    }
    errors: {
      notFound: string
      systemProtected: string
      unknownMergeVariable: string
      saveFailed: string
      deleteFailed: string
      loadFailed: string
    }
  }
  setup: {
    metadataTitle: string
    progress: string
    errors: {
      businessSaveFailed: string
      totpEnableFailed: string
      totpUriMissing: string
      recoveryCodesMissing: string
    }
    businessProfile: {
      title: string
      description: string
      businessName: string
      businessNamePlaceholder: string
      businessEmail: string
      businessEmailPlaceholder: string
      businessTaxId: string
      businessTaxIdPlaceholder: string
      defaultCurrency: string
      validation: {
        businessNameRequired: string
        businessEmailInvalid: string
        businessCountryRequired: string
        defaultCurrencyRequired: string
      }
    }
    totp: {
      description: string
      passwordPlaceholder: string
      setupAuthenticator: string
      validation: {
        passwordRequired: string
      }
    }
    done: {
      title: string
      description: string
      goToDashboard: string
    }
  }
  team: {
    accept: {
      metadataTitle: string
      title: string
      description: string
      invalidDescription: string
      invalidMessage: string
      goToLogin: string
      alreadyMemberMessage: string
      goToDashboard: string
      hasAccountMessage: string
      goToSignIn: string
      signedInMessage: string
      acceptInvitation: string
      createAccount: string
      wrongAccount: string
      signOut: string
      signUpFailed: string
      invitationInvalid: string
    }
  }
  settings: {
    metadata: {
      profile: string
      security: string
      appearance: string
      business: string
      payment: string
      invoicing: string
      taxRates: string
      email: string
      team: string
      data: string
      backup: string
      system: string
      api: string
      webhooks: string
      mcp: string
    }
    navigation: {
      business: string
      invoicing: string
      email: string
      profile: string
      security: string
      appearance: string
      payment: string
      taxRates: string
      team: string
      data: string
      backup: string
      system: string
      integrations: string
      api: string
      webhooks: string
      mcp: string
    }
    profile: {
      title: string
      description: string
      avatar: string
      uploadPhoto: string
      dropPhoto: string
      removePhoto: string
      avatarHelp: string
      uploadUrlFailed: string
      uploadFailed: string
      avatarUpdated: string
      avatarRemoved: string
      invalidAvatarFileType: string
      accountDetails: string
      displayName: string
      emailAddress: string
      emailVerificationDescription: string
      emailProviderRequired: string
      verificationEmailSent: string
      verificationEmailSentDescription: string
      profileUpdated: string
      session: string
      signOutDescription: string
      errors: {
        emailChangeFailed: string
        unauthorized: string
        avatarUpdateFailed: string
        avatarRemoveFailed: string
      }
      validation: {
        nameRequired: string
        emailInvalid: string
        avatarContentTypeRequired: string
        avatarSizeInvalid: string
        avatarTooLarge: string
      }
    }
    security: {
      title: string
      description: string
      password: string
      changePassword: {
        title: string
        description: string
        currentPassword: string
        newPassword: string
        confirmPassword: string
        currentPasswordPlaceholder: string
        newPasswordPlaceholder: string
        confirmPasswordPlaceholder: string
        submit: string
        changed: string
        changedDescription: string
      }
      twoFactor: string
      authenticatorApp: string
      authenticatorDescription: string
      reconfigure: string
      reconfigured: string
      reconfiguredDescription: string
      validation: {
        passwordRequired: string
      }
      dialog: {
        confirmTitle: string
        confirmDescription: string
        confirmPassword: string
        startFailed: string
        recoveryGenerationFailed: string
      }
    }
    appearance: {
      title: string
      description: string
      theme: string
      themeDescription: string
      themeSystem: string
      themeLight: string
      themeDark: string
      fontFamily: string
      fontFamilyDescription: string
      fontFamilySystem: string
      fontSize: string
      fontSizeDescription: string
      fontSizeCompact: string
      fontSizeDefault: string
      fontSizeComfortable: string
      density: string
      densityDescription: string
      densityCompact: string
      densityDefault: string
      densitySpacious: string
      fontFamilySample: string
      fontSizeSample: string
    }
    business: {
      title: string
      description: string
      logo: string
      logoDescription: string
      logoAlt: string
      fallbackBusinessName: string
      uploadLogo: string
      dropLogo: string
      removeLogo: string
      logoHelp: string
      uploadUrlFailed: string
      uploadFailed: string
      logoUpdated: string
      logoRemoved: string
      invalidLogoFileType: string
      saved: string
      saveProfile: string
      profileSaved: string
      saveDefaults: string
      defaultsSaved: string
      saveTaxDetails: string
      taxDetailsSaved: string
      saveAddress: string
      addressSaved: string
      profileSection: string
      profileDescription: string
      localeSection: string
      localeDescription: string
      taxSection: string
      taxDescription: string
      addressSection: string
      addressDescription: string
      businessName: string
      businessNamePlaceholder: string
      businessEmail: string
      businessEmailPlaceholder: string
      businessPhone: string
      businessPhonePlaceholder: string
      businessWebsite: string
      businessWebsitePlaceholder: string
      defaultCurrency: string
      defaultLocale: string
      selectLocale: string
      defaultTimezone: string
      selectTimezone: string
      businessTaxId: string
      businessTaxIdPlaceholder: string
      addressLine1: string
      addressLine1Placeholder: string
      addressLine2: string
      addressLine2Placeholder: string
      city: string
      cityPlaceholder: string
      state: string
      statePlaceholder: string
      postalCode: string
      postalCodePlaceholder: string
      country: string
      errors: {
        updateFailed: string
        logoUpdateFailed: string
        logoRemoveFailed: string
        hourlyRateInconvertible: string
        lateFeeInconvertible: string
        lateFeeMaxInconvertible: string
        clientRateInconvertible: string
      }
      validation: {
        nameRequired: string
        emailInvalid: string
        websiteInvalid: string
        currencyRequired: string
        localeRequired: string
        localeInvalid: string
        timezoneRequired: string
        timezoneInvalid: string
        countryRequired: string
        logoFilenameRequired: string
        logoContentTypeRequired: string
        logoSizeInvalid: string
        logoTooLarge: string
        logoObjectKeyRequired: string
      }
    }
    backup: {
      title: string
      description: string
      destinationSection: string
      destinationSectionDescription: string
      destination: string
      destinationLocal: string
      destinationS3: string
      destinationR2: string
      destinationB2: string
      destinationLocalHelp: string
      destinationRemoteHelp: string
      bucket: string
      bucketPlaceholder: string
      region: string
      regionPlaceholder: string
      regionHelp: string
      regionR2Help: string
      endpoint: string
      endpointPlaceholder: string
      endpointHelp: string
      endpointR2Help: string
      accessKey: string
      accessKeyPlaceholder: string
      secretKey: string
      secretKeyPlaceholder: string
      configuredPlaceholder: string
      changeSecret: string
      secretPreserved: string
      retentionSection: string
      retentionSectionDescription: string
      cadence: string
      cadenceDaily: string
      cadenceWeekly: string
      cadenceHelp: string
      retentionDaily: string
      retentionDailyHelp: string
      retentionWeekly: string
      retentionWeeklyHelp: string
      retentionMonthly: string
      retentionMonthlyHelp: string
      retentionWarning: string
      retentionLocalNote: string
      statusTitle: string
      statusDescription: string
      lastSuccess: string
      lastSuccessNever: string
      lastTest: string
      lastTestNever: string
      lastFailure: string
      lastFailureUnknown: string
      runManually: string
      systemLink: string
      testConnection: string
      testSucceeded: string
      saved: string
      hostedTitle: string
      hostedDescription: string
      errors: {
        updateFailed: string
        notConfigured: string
        hostedManaged: string
        testFailed: string
        authFailed: string
        permissionFailed: string
        bucketNotFound: string
        connectionFailed: string
        probeNotRemoved: string
      }
      validation: {
        destinationInvalid: string
        cadenceInvalid: string
        retentionRangeInvalid: string
        bucketRequired: string
        regionRequired: string
        endpointRequired: string
        accessKeyRequired: string
        secretKeyRequired: string
      }
    }
    payment: {
      title: string
      description: string
      bankSection: string
      bankSectionDescription: string
      bankName: string
      bankNamePlaceholder: string
      iban: string
      ibanPlaceholder: string
      paymentInstructions: string
      paymentInstructionsPlaceholder: string
      paymentInstructionsHelp: string
      stripeSection: string
      stripeSectionDescription: string
      stripePublishableKey: string
      stripePublishableKeyPlaceholder: string
      stripeSecretKey: string
      stripeSecretKeyPlaceholder: string
      stripeWebhookSecret: string
      stripeWebhookSecretPlaceholder: string
      configuredPlaceholder: string
      changeSecret: string
      encryptedValuePreserved: string
      secretPreserved: string
      save: string
      saved: string
      testStripeConnection: string
      stripeTestSucceeded: string
      saveBeforeTest: string
      cardPaymentsOffTitle: string
      cardPaymentsOffDescription: string
      lastStripeTest: string
      lastStripeTestNever: string
      errors: {
        updateFailed: string
        stripeNotConfigured: string
        stripeTestFailed: string
        stripeAuthFailed: string
        stripeConnectionFailed: string
        stripePermissionFailed: string
        stripeRateLimited: string
        stripeRejected: string
        stripeApiFailed: string
      }
      validation: {
        ibanInvalid: string
        stripePublishableKeyInvalid: string
        stripePublishableKeyRequired: string
        stripeSecretKeyInvalid: string
        stripeSecretKeyRequired: string
        stripeWebhookSecretInvalid: string
      }
    }
    invoicing: {
      title: string
      description: string
      numberingSection: string
      numberingSectionDescription: string
      invoicePrefix: string
      invoicePrefixPlaceholder: string
      invoicePrefixHelp: string
      numberPaddingWidth: string
      numberPaddingWidthHelp: string
      nextInvoiceNumber: string
      nextInvoiceNumberHelp: string
      paymentTermsDays: string
      paymentTermsDaysHelp: string
      defaultHourlyRate: string
      defaultHourlyRatePlaceholder: string
      defaultHourlyRateHelp: string
      lateFeeSection: string
      lateFeeSectionDescription: string
      lateFeeEnabled: string
      lateFeeEnabledHelp: string
      lateFeeType: string
      lateFeeTypeHelp: string
      lateFeeTypePercentage: string
      lateFeeTypeFixed: string
      lateFeePercentage: string
      lateFeePercentageHelp: string
      lateFeeAmount: string
      lateFeeAmountHelp: string
      lateFeeGraceDays: string
      lateFeeGraceDaysHelp: string
      lateFeeMax: string
      lateFeeMaxHelp: string
      lateFeeMaxPlaceholder: string
      documentDefaultsSection: string
      documentDefaultsSectionDescription: string
      defaultNotesInvoice: string
      defaultNotesInvoicePlaceholder: string
      defaultNotesInvoiceHelp: string
      defaultInvoiceFooter: string
      defaultInvoiceFooterPlaceholder: string
      defaultInvoiceFooterHelp: string
      save: string
      saved: string
      errors: {
        updateFailed: string
      }
      validation: {
        invoicePrefixTooLong: string
        invoicePrefixInvalid: string
        numberPaddingWidthInvalid: string
        nextInvoiceNumberInvalid: string
        nextInvoiceNumberForward: string
        paymentTermsDaysInvalid: string
        defaultHourlyRateInvalid: string
        lateFeePercentageInvalid: string
        lateFeeAmountInvalid: string
        lateFeeAmountRequired: string
        lateFeeGraceDaysInvalid: string
        lateFeeMaxInvalid: string
      }
    }
    taxRates: {
      title: string
      description: string
      listTitle: string
      currentDefault: string
      noDefault: string
      addRate: string
      emptyTitle: string
      emptyDescription: string
      tableName: string
      tableRate: string
      tableStatus: string
      tableActions: string
      name: string
      namePlaceholder: string
      percentage: string
      percentageHelp: string
      percentageValue: string
      defaultBadge: string
      notDefaultBadge: string
      createTitle: string
      createDescription: string
      editTitle: string
      editDescription: string
      saveCreate: string
      saveEdit: string
      editRate: string
      makeDefault: string
      deleteRate: string
      deleteTitle: string
      deleteDescription: string
      deleteDescriptionFallback: string
      confirmDelete: string
      created: string
      updated: string
      deleted: string
      defaultUpdated: string
      errors: {
        createFailed: string
        updateFailed: string
        deleteFailed: string
        notFound: string
        defaultConflict: string
      }
      validation: {
        nameRequired: string
        nameTooLong: string
        percentageInvalid: string
        idInvalid: string
      }
    }
    api: {
      title: string
      description: string
      tokensTitle: string
      tokensDescription: string
      create: string
      emptyTitle: string
      emptyDescription: string
      tableName: string
      tableScopes: string
      tableStatus: string
      tableLastUsed: string
      tableExpires: string
      tableCreated: string
      tableActions: string
      neverUsed: string
      noExpiry: string
      status: {
        active: string
        revoked: string
        expired: string
      }
      scopes: {
        clients: string
        projects: string
        invoices: string
        timeEntries: string
        expenses: string
      }
      revoke: string
      revokeTitle: string
      revokeDescription: string
      confirmRevoke: string
      revoked: string
      createTitle: string
      createDescription: string
      nameLabel: string
      namePlaceholder: string
      scopesLabel: string
      scopesDescription: string
      expiryLabel: string
      expiry: {
        "30": string
        "90": string
        "365": string
        never: string
      }
      submitCreate: string
      revealTitle: string
      revealDescription: string
      revealLabel: string
      revealWarningTitle: string
      revealWarningDescription: string
      copy: string
      copied: string
      created: string
      validation: {
        nameRequired: string
        nameTooLong: string
        scopeInvalid: string
        scopesRequired: string
        expiryInvalid: string
        tokenIdInvalid: string
      }
      errors: {
        createFailed: string
        revokeFailed: string
        notFound: string
      }
    }
    mcp: {
      title: string
      description: string
      accessTitle: string
      accessDescription: string
      statusOn: string
      statusOff: string
      onSummary: string
      offSummary: string
      turnOn: string
      turnOff: string
      turnedOn: string
      turnedOff: string
      consentReads: string
      consentLeaves: string
      consentNever: string
      consentReadOnly: string
      consentOff: string
      connectionTitle: string
      connectionDescription: string
      endpointLabel: string
      tokenStep: string
      openApiSettings: string
      headerStep: string
      commandLabel: string
      copy: string
      copied: string
      activityTitle: string
      activityDescription: string
      activityEmpty: string
      tableWhen: string
      tableTool: string
      tableToken: string
      tableOutcome: string
      unknownToken: string
      outcome: {
        returned: string
        notFound: string
        failed: string
      }
      validation: {
        enabledInvalid: string
      }
      errors: {
        updateFailed: string
      }
    }
    webhooks: {
      title: string
      description: string
      endpointsTitle: string
      endpointsDescription: string
      add: string
      emptyTitle: string
      emptyDescription: string
      tableUrl: string
      tableEvents: string
      tableStatus: string
      tableCreated: string
      tableActions: string
      eventsCount: string
      status: {
        active: string
        disabled: string
        failing: string
      }
      actions: {
        sendTest: string
        disable: string
        enable: string
        rotateSecret: string
        delete: string
      }
      createTitle: string
      createDescription: string
      urlLabel: string
      urlPlaceholder: string
      urlDescription: string
      eventsLabel: string
      eventsDescription: string
      submitCreate: string
      eventGroups: {
        clients: string
        projects: string
        invoices: string
        payments: string
        time: string
        expenses: string
      }
      events: {
        client: {
          created: string
          updated: string
          deleted: string
        }
        project: {
          created: string
          updated: string
          status_changed: string
          deleted: string
        }
        invoice: {
          created: string
          updated: string
          sent: string
          paid: string
          overdue: string
          deleted: string
        }
        payment: {
          received: string
        }
        time: {
          logged: string
        }
        expense: {
          created: string
        }
      }
      testEvent: string
      secretTitle: string
      secretDescription: string
      secretLabel: string
      secretWarningTitle: string
      secretWarningDescription: string
      copySecret: string
      copied: string
      rotateTitle: string
      rotateDescription: string
      confirmRotate: string
      deleteTitle: string
      deleteDescription: string
      confirmDelete: string
      deliveriesTitle: string
      deliveriesDescription: string
      deliveriesEmptyTitle: string
      deliveriesEmptyDescription: string
      tableEvent: string
      tableEndpoint: string
      tableAttempts: string
      tableResponse: string
      tableTime: string
      noResponse: string
      deliveryStatus: {
        pending: string
        succeeded: string
        failed: string
      }
      created: string
      deleted: string
      enabled: string
      disabled: string
      secretRotated: string
      testQueued: string
      validation: {
        urlRequired: string
        urlTooLong: string
        urlInvalid: string
        urlScheme: string
        urlCredentials: string
        urlAddress: string
        eventInvalid: string
        eventsRequired: string
        endpointIdInvalid: string
      }
      errors: {
        createFailed: string
        updateFailed: string
        deleteFailed: string
        testFailed: string
        notFound: string
        inactive: string
      }
    }
    team: {
      title: string
      description: string
      membersTitle: string
      membersCount: string
      invitationsTitle: string
      invitationsDescription: string
      invitationsEmptyTitle: string
      invitationsEmptyDescription: string
      invitationsEmptyDescriptionNoEmail: string
      invite: string
      inviteTitle: string
      inviteDescription: string
      emailPlaceholder: string
      emailWillSend: string
      emailWillNotSend: string
      selectRole: string
      sendInvite: string
      inviteSent: string
      inviteCreated: string
      changeRole: string
      changeRoleTitle: string
      changeRoleDescription: string
      changeRoleDescriptionFallback: string
      confirmRoleChange: string
      roleChanged: string
      removeMember: string
      removeTitle: string
      removeDescription: string
      removeDescriptionFallback: string
      confirmRemove: string
      removed: string
      removedSessionsKept: string
      cancelInvitation: string
      cancelInvitationTitle: string
      cancelInvitationDescription: string
      cancelInvitationDescriptionFallback: string
      confirmCancelInvitation: string
      invitationCanceled: string
      showLink: string
      linkTitle: string
      linkDescription: string
      linkDescriptionFallback: string
      linkWarningTitle: string
      linkWarningDescription: string
      copyLink: string
      linkCopied: string
      tableMember: string
      tableRole: string
      tableJoined: string
      tableInvitee: string
      tableExpires: string
      tableActions: string
      roles: {
        owner: string
        accountant: string
        assistant: string
      }
      roleDescriptions: {
        accountant: string
        assistant: string
      }
      email: {
        subject: string
        intro: string
        cta: string
        outro: string
      }
      errors: {
        memberNotFound: string
        invitationNotFound: string
        alreadyMember: string
        alreadyInvited: string
        notInvitee: string
        ownerImmutable: string
        selfRemoval: string
        roleUnchanged: string
        actionFailed: string
      }
      validation: {
        emailInvalid: string
        roleInvalid: string
        memberIdInvalid: string
        invitationIdInvalid: string
      }
    }
    email: {
      title: string
      description: string
      provider: string
      providerSmtp: string
      providerSmtpHelp: string
      providerResend: string
      providerResendHelp: string
      senderSection: string
      smtpSection: string
      resendSection: string
      testSection: string
      fromName: string
      fromNamePlaceholder: string
      fromAddress: string
      fromAddressPlaceholder: string
      smtpHost: string
      smtpHostPlaceholder: string
      smtpPort: string
      smtpUser: string
      smtpUserPlaceholder: string
      smtpPassword: string
      smtpPasswordPlaceholder: string
      smtpSecure: string
      smtpSecureHelp: string
      resendApiKey: string
      resendApiKeyPlaceholder: string
      configuredPlaceholder: string
      changeSecret: string
      secretPreserved: string
      save: string
      saved: string
      sendTest: string
      testSent: string
      testRecipient: string
      saveBeforeTest: string
      lastTestSend: string
      lastTestSendNever: string
      testSubject: string
      testText: string
      errors: {
        updateFailed: string
        notConfigured: string
        testSendFailed: string
        smtpAuthFailed: string
        smtpConnectionFailed: string
        smtpTimeout: string
        smtpTlsFailed: string
        resendAuthFailed: string
        resendRejected: string
      }
      validation: {
        providerRequired: string
        fromNameRequired: string
        fromAddressInvalid: string
        smtpHostRequired: string
        smtpPortInvalid: string
        smtpUserRequired: string
        smtpPasswordRequired: string
        resendApiKeyRequired: string
        recipientInvalid: string
      }
    }
    data: {
      title: string
      description: string
      request: {
        title: string
        description: string
        scopeLabel: string
        scopeInstance: string
        scopeInstanceHelp: string
        scopeClient: string
        scopeClientHelp: string
        clientLabel: string
        clientPlaceholder: string
        noClients: string
        submit: string
        submitted: string
        activeNotice: string
        progressNotice: string
      }
      scope: {
        instance: string
        client: string
      }
      status: {
        pending: string
        running: string
        ready: string
        failed: string
      }
      history: {
        title: string
        description: string
        emptyTitle: string
        emptyDescription: string
      }
      table: {
        scope: string
        status: string
        requested: string
        size: string
        entries: string
        actions: string
      }
      download: string
      availableUntil: string
      expired: string
      emptyValue: string
      contents: {
        title: string
        description: string
        includedTitle: string
        includedRecords: string
        includedFiles: string
        includedActivity: string
        excludedTitle: string
        excludedSecrets: string
        excludedTokens: string
        excludedAuth: string
      }
      failureReasons: {
        clientMissing: string
        assemblyFailed: string
        storageFailed: string
      }
      errors: {
        alreadyRunning: string
        clientNotFound: string
        requestFailed: string
        notReady: string
        downloadFailed: string
      }
      validation: {
        scopeInvalid: string
        clientInvalid: string
        clientRequired: string
        exportInvalid: string
      }
    }
    system: {
      title: string
    }
  }
  trash: {
    title: string
    description: string
    empty: {
      title: string
      description: string
    }
    columns: {
      record: string
      type: string
      deletedAt: string
      purgeDueAt: string
    }
    purgeNever: string
    purge: {
      never: string
      countersigned: string
      countersignedContractNamesClient: string
      heldByLiveDocuments: string
      heldByDocuments: string
    }
    narrowed: string
    showAll: string
    actions: {
      restore: string
    }
    restored: string
    restoredClientPortalOff: string
    entities: {
      client: string
      clientContact: string
      contract: string
      creditNote: string
      expense: string
      invoice: string
      lead: string
      payment: string
      project: string
      proposal: string
      recurringInvoice: string
      task: string
      taxRate: string
      template: string
      timeEntry: string
    }
    errors: {
      restoreBlocked: string
      restoreFailed: string
    }
    validation: {
      kindInvalid: string
      idInvalid: string
    }
    retention: {
      title: string
      description: string
      trashLabel: string
      trashDescription: string
      financialLabel: string
      financialDescription: string
      neverPlaceholder: string
      saved: string
      preview: string
      previewEmpty: string
      dueSoon: string
      validation: {
        rangeInvalid: string
        orderInvalid: string
      }
      errors: {
        saveFailed: string
      }
    }
  }
  backups: {
    banner: {
      neverRunTitle: string
      neverRunDescription: string
      overdueTitle: string
      overdueDescription: string
      lastRunFailedTitle: string
      lastRunFailedUnknown: string
      lastFailureAt: string
      lastSuccessAt: string
      lastSuccessNever: string
      action: string
    }
  }
}

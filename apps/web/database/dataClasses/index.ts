import { apiTokensDataClasses } from "./apiTokens"
import { authDataClasses } from "./auth"
import { organizationsDataClasses } from "./organizations"
import { settingsDataClasses } from "./settings"
import { taxRatesDataClasses } from "./taxRates"
import { templatesDataClasses } from "./templates"
import { type DataClassRegistry } from "./types"
import { webhooksDataClasses } from "./webhooks"

export * from "./types"

// Keyed by SQL table name, with columns keyed by Drizzle property name. Every module imports its
// tables as types only, so the registry loads without `lib/config/env`, which
// `database/schema/helpers.ts` reads at load.
export const dataClassRegistry: DataClassRegistry = {
  ...apiTokensDataClasses,
  ...authDataClasses,
  ...organizationsDataClasses,
  ...settingsDataClasses,
  ...taxRatesDataClasses,
  ...templatesDataClasses,
  ...webhooksDataClasses
}

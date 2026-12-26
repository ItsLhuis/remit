# Changelog

Every release of Remit is recorded here, newest first. The format follows
[Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This file is written for the operator deciding whether and when to upgrade. An entry says what
changed for the people who use and run an instance, not how the code changed; the commit history
answers that.

## Entry vocabulary

A release groups its entries under these headings, in this order, and leaves out the ones it does
not need:

- **Upgrade notes**: what an operator must know before upgrading. Every database migration the
  release applies when the container starts, anything that changes or removes stored data, every
  breaking change, and any action needed before or after the upgrade. A release with none of these
  says so in one line, so the absence is stated rather than implied.
- **Added**: capabilities that did not exist before.
- **Changed**: existing behaviour that now works differently.
- **Deprecated**: capabilities that still work and will be removed in a later release.
- **Removed**: capabilities that no longer exist.
- **Fixed**: defects corrected.
- **Security**: vulnerabilities fixed. Upgrade promptly when a release carries one.

Upcoming changes collect under **Unreleased** as they land. `pnpm version:patch`,
`pnpm version:minor` and `pnpm version:major` turn that section into the new version's dated
section, and refuse to run while it has no entries.

## [Unreleased]

### Upgrade notes

- One database migration, applied when the container starts: it adds `settings.mcp_enabled`, set to
  off on every existing instance.
- A second migration settles every issued invoice whose payments and credit notes already cover its
  total: it becomes paid, dated when it was covered, and stops being chased as overdue.
- Thirteen more migrations, applied when the container starts, rebuild the audit log and add the
  hash chain that seals it: `0013_boring_sabretooth.sql`, `0014_workable_eddie_brock.sql`,
  `0015_reshape_audit_logs.sql`, `0016_pink_lockjaw.sql`, `0017_tough_sebastian_shaw.sql`,
  `0018_stamp_audit_log_inserts.sql`, `0019_unique_demogoblin.sql`, `0020_guard_audit_seals.sql`,
  `0021_hold_audit_log_transaction_id.sql`, `0022_slow_fenris.sql`,
  `0023_guard_evidence_checkpoints.sql`, `0024_organic_snowbird.sql` and `0025_absurd_arachne.sql`.
  The rebuild copies every existing audit entry in one transaction, holding new audit entries until
  it commits, drops from their details the keys that named a person or carried typed text, and
  records one `audit.log.reshaped` entry with the number of entries copied and the keys removed.
- Migration `0015_reshape_audit_logs.sql` also turns every late-fee percentage that existing
  `invoice.late_fee.applied` audit entries stored as a number, such as `1.5` or `2`, into its text
  form, `"1.5"` or `"2"`, the form new entries store.
- **The worker refuses to start without the audit signing key.** It signs the audit log's
  checkpoints with a key Compose mounts into it alone, from `REMIT_AUDIT_SIGNING_KEY_PATH` (default
  `./secrets/audit-signing.key`). `scripts/host/upgrade.sh` creates the key when it is missing,
  before it restarts the stack, and never replaces an existing one. It also creates the audit
  directory, `REMIT_AUDIT_DIR` (default `./audit`, beside the data directory), where the worker
  appends the anchor log. [UPGRADE.md](docs/operations/UPGRADE.md) describes both.
- **On Coolify, Dokploy or another panel-managed host, create the key and the audit directory by
  hand before redeploying**, and set `REMIT_AUDIT_SIGNING_KEY_PATH` and `REMIT_AUDIT_DIR`, as step 3
  of [the panel guide](docs/deploy/coolify-and-dokploy.md) shows. Nothing runs `upgrade.sh` there,
  and without the key file the deploy fails.
- `remit:backup`, `remit:restore` and `remit:audit` sign with that key, so they now run in the
  worker: `docker compose exec -w /app/apps/web worker pnpm remit:<command>`. Run in `app`, they
  stop and print that command.
- **Edit `.env` before upgrading, or the containers refuse to start.** Replace `BETTER_AUTH_URL` and
  `NEXT_PUBLIC_APP_URL` with a single `REMIT_PUBLIC_URL` holding the same origin, with no path or
  trailing slash, and delete `NEXT_PUBLIC_STORAGE_BASE_URL` and `MINIO_PUBLIC_URL`.
- **Update `docker-compose.yml` from the repository before running the upgrade script.** The images
  are now `ghcr.io/itslhuis/remit/app` and `ghcr.io/itslhuis/remit/worker`.
- Backups now carry every stored file, so each archive is at least as large as your files; check the
  free space of the backup destination.
- MinIO no longer publishes ports 9000 and 9001, and its bucket no longer allows anonymous reads. A
  reverse-proxy route to MinIO, or anything else that reached storage directly, is no longer needed
  and no longer works.
- **If `.env` sets `SENTRY_DSN`, errors start being sent to it after this upgrade.** The variable
  used to do nothing. It must now be a DSN with a key and a numeric project id, such as
  `https://<key>@errors.example.com/1`, or the containers refuse to start. Leave it empty to keep
  sending nothing.

### Added

- A price can be lower than a cent. Unit prices take up to ten decimals, so 12,345 requests at
  0.0042 bill as 51.85, and quantities and percentages take up to six. Documents, public pages and
  the API show every decimal of a line.
- API responses carry `RateLimit-Policy` and `RateLimit` headers describing the token's own limit,
  and `Retry-After` when that limit is reached; the OpenAPI document lists them.
- The anonymous file route that serves avatars, logos and client images is rate-limited per address,
  well above what the busiest page loads.
- Error events name the source file, line and function of each server frame, and an error class the
  build renamed under the name its source gave it, rather than minified chunk positions.
- `REMIT_HEALTH_TIMEOUT_SECONDS` gives the installer and the upgrade script longer to wait for the
  app on a slow first start.
- Invoices, proposals and credit notes render from a built-in layout when no template of their type
  exists, so a new instance can send them without designing a template first.
- The public invoice page lists the credit notes applied to the invoice.
- The public API and MCP tools give an invoice its `displayStatus` (overdue and partially paid
  included), and the API invoice detail now carries `outstandingCents`.
- An invoice with a late fee says when its template would leave the fee off the PDF.
- An MCP server at `/api/mcp` lets an AI assistant read clients, projects, invoices, time entries
  and expenses through read-only tools, authenticated with the API tokens you already create in
  `/settings/api`. It is off until you turn it on in `/settings/mcp`, which says what turning it on
  shares, gives the address to connect to, and lists the latest tool calls.
- This changelog, kept in step with the version by the release commands.
- `/settings/system` links this changelog and the upgrade runbook beside the running version, and
  says that Remit does not check for updates.
- `scripts/host/install.sh` installs Remit on a host with Docker in one command: it checks the host,
  asks for the public URL and whether to run Caddy, generates every secret, writes `.env` with mode
  `0600`, starts the stack and waits until it is healthy. It shows the encryption key once and
  continues only after you confirm you stored it, and re-running it never replaces `.env` or its
  key.
- A `with-proxy` Compose profile runs Caddy in front of Remit with an automatically issued and
  renewed HTTPS certificate.
- Error tracking to a Sentry or GlitchTip project you run, off unless `SENTRY_DSN` is set. A request
  error no handler caught and a background job that failed its last attempt are reported with their
  type, code and stack frames and never their message, the request or any business data.
  `/settings/system` shows whether it is on.

### Changed

- **API v1 returns the quantity and the price of an invoice line as decimal strings.** `quantity` is
  text such as `"1.5"`, and `unitPrice`, in major units such as `"0.0042"`, replaces
  `unitPriceCents`. Every other amount is still an integer, now in the real minor unit of its
  currency, so 500 yen is `500`. The MCP tools answer in the same way.
- The data export names the price of a line `unitPrice`, a decimal in major units, instead of
  `unitPriceCents`, for documents and for recurring invoices.
- Documents write quantities and percentages without needless zeros after the decimal point, in the
  number format of the instance: `2` and `23%` instead of `2.00` and `23.00%`.
- A client's balance counts only the invoices in the client's own currency, in the list, on its page
  and in the API. What it owes in other currencies is in the summary above the list, and the client
  still reads as owing.
- Every project keeps its own currency, which it takes from its client when it is created. Once time
  is logged on it, it can no longer change currency or move to a client in another one. Time on a
  project with no rate of its own takes the number of its client's rate, or of your default rate,
  and is refused when the project's currency cannot hold it.
- When a client changes currency, its projects with no logged time follow. When the default currency
  changes, the default hourly rate, the late fees and the rates of clients with no currency of their
  own follow. Every amount keeps the number you typed, so 50.00 EUR an hour becomes 50 JPY. If the
  new currency cannot hold one of the numbers, such as 49.50 in yen, nothing changes and the message
  names what to correct.
- A fixed late fee, and a percentage with a maximum, are charged only on invoices in the default
  currency, and the log names the invoices that were skipped. A percentage with no maximum applies
  in every currency.
- The currency list follows ISO 4217. It offers currencies it left out, such as the Vietnamese dong,
  the CFA francs and the Omani rial, and no longer offers withdrawn ones, such as the Bulgarian lev.
  A record in a withdrawn currency keeps it and can still be edited.
- Filters, sorts and summaries over several currencies compare the numbers you read, so a filter
  from 100 to 600 finds both 500 JPY and 500.00 EUR.
- An amount, price, quantity or percentage that cannot be stored exactly is refused with a message
  that says why, instead of being rounded or left out. That includes amounts and totals too large to
  hold, work whose value would be too large, and a discount with no value on a recurring invoice.
- Sign-in, sign-up and password-reset limits count in Redis like every other limit, so a restart no
  longer resets them and a second replica no longer doubles them.
- `/api/metrics` answers a request without the token exactly as it answers a path that does not
  exist — a redirect to sign in, or the not-found page — instead of a JSON `404`. A scrape with the
  token is unchanged.
- The installer and upgrade script wait up to ten minutes for the app instead of five, and no longer
  give up when Docker reports the app unhealthy while its first start is still migrating; they fail
  at once only if the app container stops or restarts.
- The MCP server refuses a browser page on another host with a `403` shaped like its other refusals,
  and no longer advertises tool-list change notifications it never sends.
- Stored files live in RustFS, bundled in the Compose file and pinned to an exact release and image
  digest, reached through one S3 adapter configured by `S3_ENDPOINT`, `S3_REGION`,
  `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_BUCKET` and `S3_FORCE_PATH_STYLE`. Pointed at
  Amazon S3, Cloudflare R2 or Backblaze B2, the same variables keep the files there, in buckets you
  may create in advance for a key that cannot create or list them.
- Backup archives larger than 256 MiB are uploaded to S3, R2 and B2 destinations in parts, so an
  archive is no longer limited to 5 GiB.
- Rotating the encryption key re-encrypts backup archives through a temporary file instead of in
  memory.
- Credit notes now count toward settling an invoice: once payments and credit notes cover the total,
  the invoice is paid.
- Sending a document on an instance with no mail provider now warns that no email went out.
- Charging or adjusting a late fee re-renders the invoice PDF, so later reminders attach one showing
  the fee.
- Uploads and public files — avatars, logos, client and template images, expense receipts — are sent
  to and served from the instance's own address, so a deployment needs one hostname and one
  certificate.

### Fixed

- **Card payments charged the wrong amount in currencies such as the yen and the dinar.** An invoice
  of 500 JPY was charged as 50,000 JPY, and one of 1.250 KWD would have been charged a tenth. A card
  is now charged exactly what the invoice shows. Card payment is offered only where Stripe documents
  how to charge the amount: in currencies with two decimals, such as the euro, and in those with
  none, such as the yen, the won or the Icelandic króna. It is not offered in currencies with three
  decimals, such as the Kuwaiti dinar, nor in withdrawn ones, such as the Bulgarian lev and the
  Croatian kuna, nor for an amount Stripe cannot charge exactly, such as part of a Malagasy ariary.
- Every currency was treated as if it had two decimals. Forms, lists, documents, emails, reports and
  exports now use the decimals each one has: none for the yen, two for the euro and three for the
  dinar.
- Totals could be a cent off. Lines, discounts, tax, late fees, time and marked-up expenses are now
  computed from exact decimals and rounded half away from zero, so 0.29 at 0.50 is 0.15, the lines
  of a document add up to its total, and the time list, the reports, the dashboard and the API show
  the same value for the same work.
- A recurring invoice was not raised when its retainer was exceeded by less than half a hundredth of
  an hour. It is now raised without a line for that time.
- A recurring invoice with a retainer marked a timer that was still running as invoiced. The timer
  is now left for the next invoice.
- Time that was edited or deleted while an invoice was being raised for it could differ from what
  the invoice billed. Whichever comes second is now refused or takes the other into account.
- A filter on an amount with only a maximum typed was read as a minimum.
- The PDF of a credit note left out the discount of its lines when its template places it.
- The installer refused a public URL with a capital letter in its host or an IPv6 address, and
  accepted some numeric hosts, such as `127.1`, that the application then refused at start.
- Backups carried the database but none of the stored files — logos, avatars, receipts, attachments
  and the PDFs of issued invoices, proposals and contracts — so no restore could bring them back.
  Every backup now archives them, and a restore puts them back byte for byte, writing and verifying
  them before it replaces the database and deleting files the archive lacks only after.
- `scripts/host/upgrade.sh`, run from inside another git checkout, took that checkout for the Remit
  instance. It now always upgrades the checkout it belongs to.
- Sending an invoice or proposal on an instance with no templates marked it sent and never emailed
  it, and a credit note issued there never got a PDF.
- The public invoice page left a late fee out of its summary, so the lines it listed did not add up
  to its total.
- The public invoice page, card checkout, "mark as paid", reminders, late fees, the invoice and
  client lists, the API and the MCP tools ignored credit notes when stating what was owed.
- The templates page claimed missing types fall back to a built-in layout that did not exist.
- The background worker could not start in a container at all: its compiled bundle imported
  `next/headers`, which plain Node cannot resolve, so it restarted forever while the app stayed
  healthy. PDF rendering, reminder and overdue sweeps, recurring invoice generation and scheduled
  backups never ran on a Docker deployment.
- `pnpm remit:restore` failed after replacing the database when the archive contained no uploads,
  which was every instance whose files live in object storage, and stopped half way.
- The published application image started the background worker instead of the web server, and no
  worker image was published. Both images now build from their own Dockerfile stage.
- A published image carried `http://localhost:3000` in its browser code and could not serve any
  other address.
- The backup settings page said nothing ran backups automatically, although the worker takes one
  overnight whenever the configured cadence says one is due. It now describes the schedule.
- `scripts/host/upgrade.sh` printed rollback guidance, and claimed its backup step had completed,
  when the prerequisite check or the pre-upgrade backup failed — before anything had changed. It now
  says that nothing was changed and that the upgrade can be run again.

## History before this file

Remit has not published a tagged release. Work delivered before this changelog existed is not
reconstructed here: [README.md](README.md) describes what the product does, and `git log` records
how it was built.

export type ComposeStack = {
  // Every service of docker-compose.yml, and those it builds from this repository.
  services: string[]
  built: string[]
  // What each service's `depends_on` names: Compose starts those with it.
  dependencies: Record<string, string[]>
}

type ComposeCommand = { files: string[]; subcommand: string; args: string[] }

const COMPOSE_FILE = "docker-compose.yml"
const START_SUBCOMMANDS = ["up", "run", "create"]
const GLOBAL_OPTIONS_WITH_VALUE = [
  "--env-file",
  "--profile",
  "--project-directory",
  "--project-name",
  "-p"
]

// The images of Remit a workflow would run as published rather than as built from the commit, named
// `<job>: <service>:<tag>`. Compose pulls the image of a service nobody built, so such a job tests the
// code of an earlier commit. Each job is read on its own, because each runs on its own machine.
export function findPublishedImages(workflow: string, stack: ComposeStack): string[] {
  return Object.entries(workflowJobs(workflow)).flatMap(([job, source]) =>
    publishedImagesOfJob(runCommands(source), stack).map((image) => `${job}: ${image}`)
  )
}

export function startsRemit(workflow: string, stack: ComposeStack): boolean {
  return Object.values(workflowJobs(workflow))
    .flatMap(runCommands)
    .some((command) => startedImages(command, stack).length > 0)
}

function publishedImagesOfJob(commands: string[], stack: ComposeStack): string[] {
  const local = new Set<string>()
  const published = new Set<string>()

  for (const command of commands) {
    for (const image of pulledImages(command, stack)) local.delete(image)
    for (const image of builtImages(command, stack)) local.add(image)
    for (const image of startedImages(command, stack)) if (!local.has(image)) published.add(image)
  }

  return [...published]
}

function builtImages(command: string, stack: ComposeStack): string[] {
  const compose = parseCompose(command)
  const builds =
    compose?.subcommand === "build" ||
    (compose?.subcommand === "up" && compose.args.includes("--build"))

  return compose && builds ? namedImages(command, compose, stack) : []
}

function pulledImages(command: string, stack: ComposeStack): string[] {
  if (isHostScript(command))
    return command.includes("--no-pull") ? [] : images(stack.built, command)

  const compose = parseCompose(command)
  const pulls =
    (compose?.subcommand === "pull" && !compose.args.includes("--ignore-buildable")) ||
    (compose?.subcommand === "up" && /--pull[ =]always\b/.test(command))

  return compose && pulls ? namedImages(command, compose, stack) : []
}

function startedImages(command: string, stack: ComposeStack): string[] {
  if (isHostScript(command)) return images(stack.built, command)

  const compose = parseCompose(command)

  if (!compose || !START_SUBCOMMANDS.includes(compose.subcommand)) return []

  const args = compose.args.includes("--no-deps")
    ? compose.args
    : withDependencies(compose.args, stack)

  return namedImages(command, { ...compose, args }, stack)
}

function withDependencies(names: string[], stack: ComposeStack): string[] {
  const reached = new Set(names)

  for (const name of reached) {
    for (const dependency of stack.dependencies[name] ?? []) reached.add(dependency)
  }

  return [...reached]
}

// A command that names no service acts on all of them, and one that names other files with `-f`, as
// the test services do, on none.
function namedImages(command: string, compose: ComposeCommand, stack: ComposeStack): string[] {
  if (compose.files.length > 0 && !compose.files.includes(COMPOSE_FILE)) return []

  const named = compose.args.filter((argument) => stack.services.includes(argument))

  return images(
    named.length > 0 ? stack.built.filter((name) => named.includes(name)) : stack.built,
    command
  )
}

function images(services: string[], command: string): string[] {
  const tag = /(?:\bREMIT_IMAGE_TAG=|--image-tag[ =])(\S+)/.exec(command)?.[1] ?? "latest"

  return services.map((service) => `${service}:${tag}`)
}

function isHostScript(command: string): boolean {
  return /scripts\/host\/(?:install|upgrade)\.sh/.test(command)
}

function parseCompose(command: string): ComposeCommand | null {
  const start = /\bdocker[ -]compose\s+(.*)$/.exec(command)

  if (!start) return null

  const words = start[1].split(/[\s=]+/).map((word) => word.replaceAll(/["']/g, ""))
  const files: string[] = []

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]

    if (word === "-f" || word === "--file") {
      index += 1
      files.push(words[index].replace(/^\.\//, ""))
    } else if (GLOBAL_OPTIONS_WITH_VALUE.includes(word)) {
      index += 1
    } else if (!word.startsWith("-")) {
      return { files, subcommand: word, args: words.slice(index + 1) }
    }
  }

  return null
}

function workflowJobs(workflow: string): Record<string, string> {
  const jobs = workflow.split(/^jobs:$/m)[1] ?? ""

  return Object.fromEntries(
    jobs
      .split(/^(?= {2}[\w-]+:$)/m)
      .map((block) => [/^ {2}([\w-]+):$/m.exec(block)?.[1] ?? "", block])
      .filter(([name]) => name !== "")
  )
}

// The shell commands of a job's `run:` steps, one per entry. A literal block (`|`) keeps its lines and
// a backslash joins two; every other form folds its lines into one.
function runCommands(job: string): string[] {
  const lines = job.split("\n")

  return lines.flatMap((line, index) => {
    const run = /^( *(?:- )?)run:(.*)$/.exec(line)

    if (!run) return []

    const rest = lines.slice(index + 1)
    const end = rest.findIndex((next) => next.trim() !== "" && next.search(/\S/) <= run[1].length)
    const body = end === -1 ? rest : rest.slice(0, end)
    const inline = run[2].trim()
    const isLiteral = inline.startsWith("|")
    const source = [/^[|>]/.test(inline) ? "" : inline, ...body.map((next) => next.trim())]
    const script = isLiteral ? source.join("\n").replaceAll("\\\n", " ") : source.join(" ")

    return script
      .split(/\n|&&|;/)
      .map((command) => command.replace(/(?:^|\s)#.*$/, "").trim())
      .filter(Boolean)
  })
}

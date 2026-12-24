import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { afterEach, expect, test, vi } from "vitest"

import { type ProjectClientOption, type ProjectFormData } from "../../../types"
import { ProjectForm } from "../ProjectForm"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() })
}))

vi.mock("../../../mutations", () => ({
  createProject: vi.fn(),
  updateProject: vi.fn()
}))

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } })
}))

const clients: ProjectClientOption[] = [
  { id: "00000000-0000-4000-8000-000000000d01", name: "Acme", currency: "USD" },
  { id: "00000000-0000-4000-8000-000000000d02", name: "Globex", currency: "GBP" }
]

const project: ProjectFormData = {
  id: "00000000-0000-4000-8000-000000000d03",
  clientId: "00000000-0000-4000-8000-000000000d01",
  currency: "EUR",
  name: "Website redesign",
  budget: "1500.00",
  hourlyRate: "90.00",
  startDate: "",
  endDate: "",
  description: ""
}

async function chooseClient(name: string): Promise<void> {
  await userEvent.click(screen.getByRole("combobox", { name: "projects.fields.client" }))
  await userEvent.click(screen.getByRole("option", { name }))
}

afterEach(cleanup)

test("names the project's own currency until another client is chosen", async () => {
  render(<ProjectForm mode="edit" clients={clients} project={project} />)

  expect(screen.getByLabelText("projects.fields.budget (EUR)")).toHaveValue("1500.00")
  expect(screen.getByLabelText("projects.fields.hourlyRate (EUR)")).toHaveValue("90.00")

  await chooseClient("Globex")

  expect(screen.getByLabelText("projects.fields.budget (GBP)")).toHaveValue("1500.00")

  await chooseClient("Acme")

  expect(screen.getByLabelText("projects.fields.budget (EUR)")).toHaveValue("1500.00")
})

test("names the client's currency for a new project", async () => {
  render(<ProjectForm mode="create" clients={clients} />)

  await chooseClient("Acme")

  expect(screen.getByLabelText("projects.fields.budget (USD)")).toHaveValue("")
})

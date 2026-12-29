import { beforeEach, expect, test } from "vitest"

import {
  makeClient,
  makeClientContact,
  makeProject,
  makeProposal,
  makeSettings
} from "@/tests/factories"

import { buildProposalDocumentData } from "../documentData"
import { buildProposalPdfDocument } from "../pdfDocument"
import { getProposalDetail } from "../queries"

beforeEach(async () => {
  await makeSettings({ businessName: "Studio Remit" })
})

test("addresses a proposal email to the client's primary contact", async () => {
  const client = await makeClient({ name: "Acme Studio", email: "billing@acme.test" })

  await makeClientContact({
    clientId: client.id,
    name: "Sam Reyes",
    email: "signatory@acme.test",
    isPrimary: true
  })

  const proposal = await makeProposal({ clientId: client.id })

  const document = await buildProposalDocumentData(proposal.id)

  expect(document?.recipientEmail).toBe("signatory@acme.test")
  expect(document?.recipientName).toBe("Sam Reyes")
  expect(document?.renderData.values["client.name"]).toBe("Acme Studio")
})

test("falls back to the client's own address when no contact holds the slot", async () => {
  const client = await makeClient({ name: "Acme Studio", email: "billing@acme.test" })

  await makeClientContact({ clientId: client.id, email: "nobody@acme.test" })

  const proposal = await makeProposal({ clientId: client.id })

  const document = await buildProposalDocumentData(proposal.id)

  expect(document?.recipientEmail).toBe("billing@acme.test")
})

test("names the client of a proposal under a project on the page, the email and the PDF", async () => {
  const client = await makeClient({ name: "Acme Studio", email: "billing@acme.test" })
  const project = await makeProject({ clientId: client.id, name: "Rebrand" })
  const proposal = await makeProposal({ projectId: project.id })

  const detail = await getProposalDetail({ id: proposal.id })
  const document = await buildProposalDocumentData(proposal.id)
  const pdf = await buildProposalPdfDocument(proposal.id)

  expect(detail).toMatchObject({
    projectName: "Rebrand",
    clientId: client.id,
    clientName: "Acme Studio"
  })
  expect(document?.recipientEmail).toBe("billing@acme.test")
  expect(document?.renderData.values["client.name"]).toBe("Acme Studio")
  expect(JSON.stringify(pdf)).toContain("Acme Studio")
})

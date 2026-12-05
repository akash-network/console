import { faker } from "@faker-js/faker";
import { describe, expect, it } from "bun:test";

import { reachesUnattributedRows, readAccountEmail, readRequestIdentity } from "./request-identity";

describe(readRequestIdentity.name, () => {
  it("reads a user without an organization", () => {
    const userId = faker.string.uuid();

    expect(readRequestIdentity({ "x-user-id": userId })).toEqual({ userId, organizationId: null, organizationType: null, projectId: null, membership: null });
  });

  it("reads the organization and project to stamp without a membership when no role is minted", () => {
    const { headers, userId, organizationId, projectId } = setup();

    expect(readRequestIdentity({ ...headers, "x-project-scope": JSON.stringify({ kind: "all" }) })).toEqual({
      userId,
      organizationId,
      organizationType: "personal",
      projectId,
      membership: null
    });
  });

  it("reads the membership when a role is minted", () => {
    const { headers, userId, organizationId, projectId } = setup();
    const projectScope = { kind: "projects", projectIds: [projectId, faker.string.uuid()], writableProjectIds: [projectId] };

    expect(readRequestIdentity({ ...headers, "x-organization-role": "member", "x-project-scope": JSON.stringify(projectScope) })).toEqual({
      userId,
      organizationId,
      organizationType: "personal",
      projectId,
      membership: { organizationId, role: "member", projectScope }
    });
  });

  it("reads a scope that names no writable projects as one writing to none", () => {
    const { headers, projectId } = setup();
    const projectScope = JSON.stringify({ kind: "projects", projectIds: [projectId] });

    expect(readRequestIdentity({ ...headers, "x-organization-role": "member", "x-project-scope": projectScope })?.membership?.projectScope).toEqual({
      kind: "projects",
      projectIds: [projectId],
      writableProjectIds: []
    });
  });

  it("reads a scope reaching every project", () => {
    const { headers, organizationId } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-role": "owner", "x-project-scope": JSON.stringify({ kind: "all" }) })?.membership).toEqual({
      organizationId,
      role: "owner",
      projectScope: { kind: "all" }
    });
  });

  it("reads no organization type when none is minted", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-type": undefined })?.organizationType).toBeNull();
  });

  it("rejects an organization type that does not exist", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-type": "enterprise" })).toBeUndefined();
  });

  it("rejects a request without a user", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-user-id": undefined })).toBeUndefined();
    expect(readRequestIdentity({ ...headers, "x-user-id": "" })).toBeUndefined();
  });

  it("rejects identifiers that are not uuids", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-id": "acme" })).toBeUndefined();
    expect(readRequestIdentity({ ...headers, "x-project-id": "default" })).toBeUndefined();
  });

  it("rejects a role without an organization", () => {
    const { headers } = setup();

    expect(
      readRequestIdentity({ ...headers, "x-organization-id": undefined, "x-organization-role": "owner", "x-project-scope": JSON.stringify({ kind: "all" }) })
    ).toBeUndefined();
  });

  it("rejects a role that does not exist", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-role": "superuser", "x-project-scope": JSON.stringify({ kind: "all" }) })).toBeUndefined();
  });

  it("rejects a role without a readable project scope", () => {
    const { headers } = setup();

    expect(readRequestIdentity({ ...headers, "x-organization-role": "admin" })).toBeUndefined();
    expect(readRequestIdentity({ ...headers, "x-organization-role": "admin", "x-project-scope": "{" })).toBeUndefined();
    expect(readRequestIdentity({ ...headers, "x-organization-role": "admin", "x-project-scope": JSON.stringify({ kind: "projects" }) })).toBeUndefined();
    expect(
      readRequestIdentity({ ...headers, "x-organization-role": "admin", "x-project-scope": JSON.stringify({ kind: "projects", projectIds: ["default"] }) })
    ).toBeUndefined();
  });

  function setup() {
    const userId = faker.string.uuid();
    const organizationId = faker.string.uuid();
    const projectId = faker.string.uuid();
    const headers = { "x-user-id": userId, "x-organization-id": organizationId, "x-organization-type": "personal", "x-project-id": projectId };

    return { headers, userId, organizationId, projectId };
  }
});

describe(reachesUnattributedRows.name, () => {
  it("reaches the unattributed rows from no organization or from a personal one", () => {
    expect(reachesUnattributedRows({ organizationId: null, organizationType: null })).toBe(true);
    expect(reachesUnattributedRows({ organizationId: faker.string.uuid(), organizationType: "personal" })).toBe(true);
  });

  it("keeps them out of reach from a team organization or one of unknown type", () => {
    expect(reachesUnattributedRows({ organizationId: faker.string.uuid(), organizationType: "team" })).toBe(false);
    expect(reachesUnattributedRows({ organizationId: faker.string.uuid(), organizationType: null })).toBe(false);
  });
});

describe(readAccountEmail.name, () => {
  it("reads a verified account email", () => {
    expect(readAccountEmail({ "x-user-email": "owner@example.com", "x-user-email-verified": "true" })).toEqual({
      address: "owner@example.com",
      isVerified: true
    });
  });

  it("reads an account email as unverified unless it is minted as verified", () => {
    expect(readAccountEmail({ "x-user-email": "owner@example.com", "x-user-email-verified": "false" })).toEqual({
      address: "owner@example.com",
      isVerified: false
    });
    expect(readAccountEmail({ "x-user-email": "owner@example.com" })).toEqual({ address: "owner@example.com", isVerified: false });
  });

  it("reads no account email when none is minted or it is malformed", () => {
    expect(readAccountEmail({})).toBeNull();
    expect(readAccountEmail({ "x-user-email": "owner" })).toBeNull();
    expect(readAccountEmail({ "x-user-email": "owner@example.com", "x-user-email-verified": "yes" })).toBeNull();
  });
});

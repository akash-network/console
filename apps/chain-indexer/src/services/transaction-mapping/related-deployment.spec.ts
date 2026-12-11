import { describe, expect, it } from "vitest";

import { findRelatedDeployment } from "@src/services/transaction-mapping/related-deployment";

describe(findRelatedDeployment.name, () => {
  const deployment = { owner: "akash1owner", dseq: "42" };

  it.each(["id", "bid_id", "bidId", "lease_id", "leaseId", "order", "deployment_id", "deploymentId"])("reads the deployment from the %s of an Akash message", field => {
    const data = { [field]: { ...deployment, gseq: 1, oseq: 1, provider: "akash1provider" } };

    expect(findRelatedDeployment("/akash.market.v1beta5.MsgCreateLease", data)).toEqual(deployment);
  });

  it("reads the deployment from the escrow account a deposit funds", () => {
    const data = { id: { xid: "akash1owner/42", scope: "deployment" }, signer: "akash1signer" };

    expect(findRelatedDeployment("/akash.escrow.v1.MsgAccountDeposit", data)).toEqual(deployment);
  });

  it("finds no deployment in an escrow account that is not a deployment's", () => {
    expect(findRelatedDeployment("/akash.escrow.v1.MsgAccountDeposit", { id: { xid: "akash1owner/42/1/1/akash1provider", scope: "bid" } })).toBeNull();
    expect(findRelatedDeployment("/akash.escrow.v1.MsgAccountDeposit", { id: { xid: "prefix akash1owner/42", scope: "deployment" } })).toBeNull();
    expect(findRelatedDeployment("/akash.escrow.v1.MsgAccountDeposit", { id: { xid: 42 } })).toBeNull();
  });

  it("skips an id that does not name a deployment and reads the next one", () => {
    const data = { id: { owner: "akash1owner", dseq: { low: 42, high: 0 } }, lease_id: deployment };

    expect(findRelatedDeployment("/akash.market.v1beta5.MsgCloseLease", data)).toEqual(deployment);
    expect(findRelatedDeployment("/akash.market.v1beta5.MsgCloseLease", { id: { owner: 1, dseq: "42" } })).toBeNull();
    expect(findRelatedDeployment("/akash.market.v1beta5.MsgCloseLease", { id: [deployment] })).toBeNull();
  });

  it("finds no deployment in a message of another module or in a missing body", () => {
    expect(findRelatedDeployment("/cosmos.bank.v1beta1.MsgSend", { id: deployment })).toBeNull();
    expect(findRelatedDeployment("/akash.cert.v1.MsgCreateCertificate", { owner: "akash1owner" })).toBeNull();
    expect(findRelatedDeployment("/akash.deployment.v1beta4.MsgCloseDeployment", null)).toBeNull();
    expect(findRelatedDeployment("/akash.deployment.v1beta4.MsgCloseDeployment", [deployment])).toBeNull();
  });

  it("reads the first deployment the decoded inner messages of an authz exec name", () => {
    const data = {
      grantee: "akash1grantee",
      msgs: [
        "opaque",
        { typeUrl: "/cosmos.bank.v1beta1.MsgSend", decoded: { id: { owner: "akash1other", dseq: "1" } } },
        { typeUrl: "/akash.deployment.v1beta4.MsgCloseDeployment", decoded: null },
        { typeUrl: "/akash.deployment.v1beta4.MsgCloseDeployment", decoded: { id: deployment } },
        { typeUrl: "/akash.deployment.v1beta4.MsgCloseDeployment", decoded: { id: { owner: "akash1later", dseq: "2" } } }
      ]
    };

    expect(findRelatedDeployment("/cosmos.authz.v1beta1.MsgExec", data)).toEqual(deployment);
  });

  it("finds no deployment in an authz exec without decoded Akash messages", () => {
    expect(findRelatedDeployment("/cosmos.authz.v1beta1.MsgExec", { msgs: [{ type_url: "/akash.deployment.v1beta4.MsgCloseDeployment", value: "AA==" }] })).toBeNull();
    expect(findRelatedDeployment("/cosmos.authz.v1beta1.MsgExec", { msgs: [{ typeUrl: 7, decoded: { id: deployment } }] })).toBeNull();
    expect(findRelatedDeployment("/cosmos.authz.v1beta1.MsgExec", { msgs: "none", id: deployment })).toBeNull();
  });
});

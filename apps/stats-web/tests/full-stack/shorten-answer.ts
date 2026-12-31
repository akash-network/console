import { fromBase64, toBase64 } from "@cosmjs/encoding";
import { QueryProposalsResponse } from "cosmjs-types/cosmos/gov/v1/query";
import { QueryValidatorDelegationsResponse, QueryValidatorsResponse } from "cosmjs-types/cosmos/staking/v1beta1/query";
import { BondStatus } from "cosmjs-types/cosmos/staking/v1beta1/staking";

const ACTIVE_VALIDATORS_KEPT = 20;
const INACTIVE_VALIDATORS_KEPT = 3;
const DELEGATIONS_KEPT = 5;

const FIRST_PROPOSAL_KEPT = 350;

interface StateAnswer {
  result: { response: { value: string | null } };
}

interface BlockAnswer {
  result: { block: { last_commit: { signatures: Array<{ signature: string | null }> } } };
}

/** Mainnet has 160,000 delegations and proposals that hold whole programs, which would make a recording of many megabytes. */
export function shortenState(queryPath: string, answer: unknown): unknown {
  const { response } = (answer as StateAnswer).result;
  return response.value ? { result: { response: { ...response, value: shortenValue(queryPath, response.value) } } } : answer;
}

function shortenValue(queryPath: string, value: string): string {
  switch (queryPath) {
    case "/cosmos.staking.v1beta1.Query/Validators":
      return shortenValidators(value);
    case "/cosmos.staking.v1beta1.Query/ValidatorDelegations":
      return shortenDelegations(value);
    case "/cosmos.gov.v1.Query/Proposals":
      return shortenProposals(value);
    default:
      return value;
  }
}

/** The indexer reads who signed a block, never the signatures themselves, which do not compress. */
export function withoutSignatures(answer: unknown): unknown {
  const { result } = answer as BlockAnswer;
  const signatures = result.block.last_commit.signatures.map(signature => ({ ...signature, signature: null }));
  return { result: { ...result, block: { ...result.block, last_commit: { ...result.block.last_commit, signatures } } } };
}

function shortenValidators(value: string): string {
  const { validators } = QueryValidatorsResponse.decode(fromBase64(value));
  const byStake = validators.sort((a, b) => Number(BigInt(b.tokens) - BigInt(a.tokens)));
  const active = byStake.filter(({ status }) => status === BondStatus.BOND_STATUS_BONDED).slice(0, ACTIVE_VALIDATORS_KEPT);
  const inactive = byStake.filter(({ status }) => status !== BondStatus.BOND_STATUS_BONDED).slice(0, INACTIVE_VALIDATORS_KEPT);
  return toBase64(QueryValidatorsResponse.encode(QueryValidatorsResponse.fromPartial({ validators: [...active, ...inactive] })).finish());
}

function shortenDelegations(value: string): string {
  const { delegationResponses } = QueryValidatorDelegationsResponse.decode(fromBase64(value));
  return toBase64(
    QueryValidatorDelegationsResponse.encode(
      QueryValidatorDelegationsResponse.fromPartial({ delegationResponses: delegationResponses.slice(0, DELEGATIONS_KEPT) })
    ).finish()
  );
}

function shortenProposals(value: string): string {
  const { proposals, pagination } = QueryProposalsResponse.decode(fromBase64(value));
  return toBase64(
    QueryProposalsResponse.encode(
      QueryProposalsResponse.fromPartial({ proposals: proposals.filter(({ id }) => Number(id) >= FIRST_PROPOSAL_KEPT), pagination })
    ).finish()
  );
}

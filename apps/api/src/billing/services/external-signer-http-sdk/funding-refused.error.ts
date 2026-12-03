const FUNDING_REFUSALS = ["frozen", "limit_reached"] as const;

export type FundingRefusal = (typeof FUNDING_REFUSALS)[number];

/** Shaped so `isHttpError` accepts it; the message reaches the caller, so it must never say why the signer refused. */
export class FundingRefusedError extends Error {
  readonly expose = true;
  readonly status = 503;
  readonly statusCode = 503;

  constructor(readonly fundingRefusal: FundingRefusal) {
    super("This can't be completed right now, and your balance was not changed. Please try again later.");
    this.name = new.target.name;
  }
}

export function isFundingRefused(error: unknown): error is FundingRefusedError {
  return error instanceof FundingRefusedError;
}

/** A name this API does not know reads as no refusal, so a newer signer's answer is retried like any other failure. */
export function fundingRefusalOf(signerAnswer: unknown): FundingRefusal | undefined {
  const named = (signerAnswer as { data?: { fundingRefusal?: unknown } } | null | undefined)?.data?.fundingRefusal;

  return FUNDING_REFUSALS.find(refusal => refusal === named);
}

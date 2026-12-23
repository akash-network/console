import type { SDLInput } from "@akashnetwork/chain-sdk/web";
import * as verification from "@akashnetwork/chain-sdk/web";
import * as current from "@akashnetwork/current-chain-sdk/web";

// The published verification SDK predates HTTP proxy options. Select the SDK
// before validation so an invalid verification policy can never be discarded.
function usesVerification(input: SDLInput): boolean {
  return Object.values(input?.profiles?.placement ?? {}).some(placement => placement != null && Object.hasOwn(placement, "verification"));
}

export function generateManifest(input: SDLInput) {
  if (usesVerification(input)) return verification.generateManifest(input);

  const result = current.generateManifest(input);
  if (!result.ok) return result;

  const { groups, reclamation, groupSpecs } = result.value;
  return {
    ok: true as const,
    value: {
      groups,
      reclamation,
      groupSpecs: groupSpecs.map(group => ({
        ...group,
        requirements: group.requirements && { ...group.requirements, verification: undefined }
      }))
    }
  };
}

export function validateSDL(input: SDLInput) {
  return usesVerification(input) ? verification.validateSDL(input) : current.validateSDL(input);
}

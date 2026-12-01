import { singleton } from "tsyringe";

import { BidController } from "@src/bid/controllers/bid/bid.controller";
import { DeploymentController } from "@src/deployment/controllers/deployment/deployment.controller";
import { DeploymentSettingController } from "@src/deployment/controllers/deployment-setting/deployment-setting.controller";
import { SdlService } from "@src/deployment/services/sdl/sdl.service";
import type { AssistantAction, AssistantActionOf, ServiceResources } from "@src/feedback/http-schemas/assistant-action.schema";
import { AssistantProposalWithheldError, AssistantToolError } from "@src/feedback/lib/assistant-tool-error/assistant-tool-error";
import type { ProposalActionType, ProposalArguments } from "@src/feedback/lib/assistant-tools/assistant-tool-arguments";
import { type DeploymentCost, deploymentCostOf } from "@src/feedback/lib/deployment-cost/deployment-cost";
import { redactSecrets } from "@src/feedback/lib/redact-secrets/redact-secrets";
import { keepsPlacementPricing, keepsPricing, withDefaultPricing } from "@src/feedback/lib/sdl-pricing/sdl-pricing";
import { sdlWithResources } from "@src/feedback/lib/sdl-resources/sdl-with-resources";
import { type SdlServiceSummary, summarizeSdl } from "@src/feedback/lib/sdl-summary/sdl-summary";
import { unmountableVolumesOf } from "@src/feedback/lib/sdl-volumes/sdl-volumes";
import { AssistantAccountToolsService } from "@src/feedback/services/assistant-account-tools/assistant-account-tools.service";
import { AssistantBidToolsService, type SdlAvailability } from "@src/feedback/services/assistant-bid-tools/assistant-bid-tools.service";
import { PricingService } from "@src/pricing/services/pricing/pricing.service";

export interface ProposalContext {
  isTrialing: boolean | null;
  /** The browser said the configure page's form is open, so it can answer the configure form tools. */
  configureFormOpen?: boolean;
  /** Template SDLs held back earlier in the turn for having no bidders, whose pricing an adjusted SDL has to keep. */
  withheldTemplateSdls: string[];
}

const CHANGED_PRICING_MESSAGE =
  "This SDL changes the price or denom of the template or deployment it is based on. Keep its pricing exactly and change only placement attributes or resources, or pick another template by templateId.";

type ResourceChange = ProposalArguments<"redeploy_with_resources">["services"][string];

function serviceNamed(services: SdlServiceSummary[], name: string): SdlServiceSummary {
  const service = services.find(({ service }) => service === name);
  if (!service)
    throw new AssistantToolError(
      `The deployment has no service named ${JSON.stringify(name)}.`,
      `Its services are: ${services.map(({ service }) => service).join(", ")}`
    );

  return service;
}

function looksSecret(name: string, value: string): boolean {
  const entry = `${name}=${value}`;
  return redactSecrets(entry) !== entry;
}

function resourcesAfter(before: ServiceResources, change: ResourceChange): ServiceResources {
  const gpu = change.gpu ? (change.gpu.units === 0 ? null : { units: change.gpu.units, models: change.gpu.models ?? before.gpu?.models ?? [] }) : before.gpu;

  return {
    cpu: change.cpu ?? before.cpu,
    memory: change.memory ?? before.memory,
    storage: change.storage ? [change.storage, ...before.storage.slice(1)] : before.storage,
    gpu,
    count: change.count ?? before.count
  };
}

/** Builds the typed action a card renders; every value it shows is read here, never taken from the model's prose. */
@singleton()
export class AssistantProposalService {
  constructor(
    private readonly deploymentController: DeploymentController,
    private readonly deploymentSettingController: DeploymentSettingController,
    private readonly bidController: BidController,
    private readonly sdlService: SdlService,
    private readonly accountTools: AssistantAccountToolsService,
    private readonly bidTools: AssistantBidToolsService,
    private readonly pricingService: PricingService
  ) {}

  async propose<T extends ProposalActionType>(type: T, args: ProposalArguments<T>, context: ProposalContext): Promise<AssistantAction> {
    const input = { type, args } as { [K in ProposalActionType]: { type: K; args: ProposalArguments<K> } }[ProposalActionType];

    switch (input.type) {
      case "create_deployment":
        return await this.#createDeployment(input.args, context);
      case "choose_bid":
        return await this.#chooseBid(input.args);
      case "update_deployment":
        return await this.#updateDeployment(input.args);
      case "set_secret":
        return await this.#setSecret(input.args);
      case "set_registry_credentials":
        return await this.#setRegistryCredentials(input.args);
      case "redeploy_with_resources":
        return await this.#redeployWithResources(input.args, context);
      case "rename_deployment":
        return { type: "rename_deployment", tier: "confirm", dseq: input.args.dseq, from: (await this.#deployment(input.args.dseq)).name, to: input.args.name };
      case "add_runtime_hours":
        return await this.#addRuntimeHours(input.args);
      case "remove_runtime_limit":
        return { type: "remove_runtime_limit", tier: "confirm", dseq: input.args.dseq, currentLimitHours: await this.#currentRuntimeLimit(input.args.dseq) };
      case "close_deployment":
        return await this.#closeDeployment(input.args);
      case "send_manifest_again":
        await this.#activeDeployment(input.args.dseq);
        return { type: "send_manifest_again", tier: "confirm", dseq: input.args.dseq };
      case "create_alert":
        await this.#activeDeployment(input.args.dseq);
        return { type: "create_alert", tier: "confirm", alert: "deployment_closed", dseq: input.args.dseq, channel: "email" };
      case "open_in_editor":
        return await this.#openInEditor(input.args, context);
      default:
        return this.#withoutLookup(input);
    }
  }

  #withoutLookup(
    input: { [K in ProposalActionType]: { type: K; args: ProposalArguments<K> } }[Exclude<
      ProposalActionType,
      | "create_deployment"
      | "choose_bid"
      | "update_deployment"
      | "set_secret"
      | "set_registry_credentials"
      | "redeploy_with_resources"
      | "rename_deployment"
      | "add_runtime_hours"
      | "remove_runtime_limit"
      | "close_deployment"
      | "send_manifest_again"
      | "create_alert"
      | "open_in_editor"
    >]
  ): AssistantAction {
    switch (input.type) {
      case "move_deployment":
        return { type: "move_deployment", tier: "confirm", ...input.args };
      case "redeem_coupon":
        return { type: "redeem_coupon", tier: "confirm", code: input.args.code ?? null };
      case "save_as_template":
        return { type: "save_as_template", tier: "confirm", dseq: input.args.dseq, title: input.args.title, description: input.args.description ?? null };
      case "favorite_provider":
        return { type: "favorite_provider", tier: "confirm", provider: input.args.provider };
      case "request_hardware":
        return { type: "request_hardware", tier: "confirm", ...input.args, notes: input.args.notes ?? null };
      case "request_feature":
        return { type: "request_feature", tier: "confirm", request: input.args.request };
      case "buy_credits":
        return { type: "buy_credits", tier: "deep_link", amountUsd: input.args.amountUsd ?? null };
      case "configure_auto_recharge":
        return { type: "configure_auto_recharge", tier: "deep_link", thresholdUsd: input.args.thresholdUsd ?? null, amountUsd: input.args.amountUsd ?? null };
      case "edit_configure_form":
        return {
          type: "edit_configure_form",
          tier: "confirm",
          reason: input.args.reason,
          services: Object.entries(input.args.services ?? {}).map(([service, changes]) => ({ service, changes })),
          placements: Object.entries(input.args.placements ?? {}).map(([placement, changes]) => ({ placement, changes }))
        };
    }
  }

  /** The model never chooses a price: an SDL it wrote gets Console's default ceiling, and one adjusted from a held-back template keeps that template's. */
  pricedSdl(sdl: string, context: ProposalContext): string {
    const withheldTemplateSdl = context.withheldTemplateSdls.at(-1);
    if (!withheldTemplateSdl) return withDefaultPricing(sdl);

    this.#assertKeepsPricing(keepsPricing(withheldTemplateSdl, sdl));
    return sdl;
  }

  #assertKeepsPricing(keeps: boolean) {
    if (!keeps) throw new AssistantToolError(CHANGED_PRICING_MESSAGE);
  }

  #assertMountableVolumes(sdl: string) {
    const volumes = unmountableVolumesOf(sdl);
    if (volumes.length > 0)
      throw new AssistantToolError(
        "This SDL mounts volumes that are neither persistent nor RAM, which providers do not mount. Give each mounted volume persistent: true and a class (beta1 HDD, beta2 SSD, beta3 NVMe), use class: ram with persistent: false for shared memory, or remove the volume.",
        volumes.join(", ")
      );
  }

  async #createDeployment(args: ProposalArguments<"create_deployment">, context: ProposalContext): Promise<AssistantActionOf<"create_deployment">> {
    if (args.templateId) this.accountTools.refuseMarketplaceTemplate(args.templateId);
    if (args.sdl) this.#assertMountableVolumes(args.sdl);
    const sdl = args.sdl ? this.pricedSdl(args.sdl, context) : await this.accountTools.templateSdl(args.templateId as string);

    const availability = await this.bidTools.checkAvailability(sdl, { isTrialing: context.isTrialing === true });
    if (availability.providersAbleToBid === 0) {
      if (!args.sdl) context.withheldTemplateSdls.push(sdl);
      throw new AssistantProposalWithheldError({ ...availability, ...(!args.sdl && { templateSdl: sdl }) });
    }

    const parsed = this.sdlService.parse(sdl);
    const services = (parsed.ok && summarizeSdl(parsed.value)) || [];

    return {
      type: "create_deployment",
      tier: "confirm",
      templateId: args.templateId ?? null,
      sdl,
      name: args.name ?? null,
      runtimeLimitHours: args.runtimeLimitHours ?? null,
      services: services.map(({ service, image, resources }) => ({ service, image, resources })),
      providersAbleToBid: availability.providersAbleToBid,
      cost: await this.#costOf(sdl)
    };
  }

  async #costOf(sdl: string): Promise<DeploymentCost | null> {
    const manifest = await this.sdlService.generateManifest(sdl);
    if (!manifest.ok) return null;

    return deploymentCostOf(manifest.value.groupSpecs, ({ cpuMillis, memoryBytes, storageBytes }) =>
      this.pricingService.getAkashPricing(cpuMillis, memoryBytes, storageBytes)
    );
  }

  async #openInEditor({ dseq, templateId, sdl }: ProposalArguments<"open_in_editor">, context: ProposalContext): Promise<AssistantActionOf<"open_in_editor">> {
    if (sdl && templateId) this.accountTools.refuseMarketplaceTemplate(templateId);
    const template = templateId ? await this.accountTools.templateReview(templateId) : undefined;

    return {
      type: "open_in_editor",
      tier: "deep_link",
      dseq: dseq ?? null,
      templateId: templateId ?? null,
      sdl: sdl ? await this.#editorSdl(sdl, { dseq, templateId }, context) : null,
      ...(template && { template })
    };
  }

  /** An SDL based on a deployment or template edits a ceiling the user already has; a deployment edit is held to the card's stricter per-placement check. */
  async #editorSdl(sdl: string, { dseq, templateId }: { dseq?: string; templateId?: string }, context: ProposalContext): Promise<string> {
    this.#assertMountableVolumes(sdl);
    if (dseq) this.#assertKeepsPricing(keepsPlacementPricing(await this.#consoleSdl(dseq), sdl));
    else if (templateId) this.#assertKeepsPricing(keepsPricing(await this.accountTools.templateSdl(templateId), sdl));
    else return this.pricedSdl(sdl, context);

    return sdl;
  }

  async #consoleSdl(dseq: string): Promise<string> {
    const { consoleSettings } = await this.#deployment(dseq);
    if (!consoleSettings) throw new AssistantToolError(`Console holds no readable SDL for deployment ${dseq}, so it cannot be changed from here.`);

    return consoleSettings.sdl;
  }

  async #chooseBid({ dseq, choices }: ProposalArguments<"choose_bid">): Promise<AssistantActionOf<"choose_bid">> {
    const { data: bids } = await this.bidController.list(dseq);

    return {
      type: "choose_bid",
      tier: "confirm",
      dseq,
      choices: choices.map(({ gseq, oseq, provider }) => {
        const match = bids.find(({ bid }) => bid.state === "open" && bid.id.gseq === gseq && bid.id.oseq === oseq && bid.id.provider === provider);
        if (!match)
          throw new AssistantToolError(`There is no open bid from this provider for group ${gseq}/${oseq}. Read the bids again with get_bids.`, provider);

        return { gseq, oseq, provider, price: match.bid.price };
      })
    };
  }

  async #updateDeployment({ dseq, services }: ProposalArguments<"update_deployment">): Promise<AssistantActionOf<"update_deployment">> {
    const { data, declared } = await this.#deploymentWithServices(dseq);

    return {
      type: "update_deployment",
      tier: "confirm",
      dseq,
      name: data.name,
      manifestVersion: data.consoleSettings!.manifestVersion,
      services: Object.entries(services).map(([name, patch]) => {
        const { image, command, args, envKeys, expose, storage } = serviceNamed(declared, name);
        const secretLike = Object.entries(patch.env ?? {}).find(([key, value]) => value !== null && looksSecret(key, value));
        if (secretLike)
          throw new AssistantToolError(
            `${secretLike[0]} looks like a secret. Propose it with propose_set_secret so the user types the value in a secure input.`
          );

        return { service: name, before: { image, command, args, envKeys, expose, storage }, patch };
      })
    };
  }

  async #setSecret({ dseq, service, name }: ProposalArguments<"set_secret">): Promise<AssistantActionOf<"set_secret">> {
    const { declared } = await this.#deploymentWithServices(dseq);
    return { type: "set_secret", tier: "confirm", dseq, service, name, replacesExisting: serviceNamed(declared, service).envKeys.includes(name) };
  }

  async #setRegistryCredentials({
    dseq,
    service,
    host,
    usernameHint
  }: ProposalArguments<"set_registry_credentials">): Promise<AssistantActionOf<"set_registry_credentials">> {
    const { declared } = await this.#deploymentWithServices(dseq);
    return {
      type: "set_registry_credentials",
      tier: "confirm",
      dseq,
      service,
      image: serviceNamed(declared, service).image,
      host,
      usernameHint: usernameHint ?? null
    };
  }

  async #redeployWithResources(
    { dseq, reason, services }: ProposalArguments<"redeploy_with_resources">,
    context: ProposalContext
  ): Promise<AssistantActionOf<"redeploy_with_resources">> {
    const { data, declared } = await this.#deploymentWithServices(dseq);
    const changes = Object.entries(services).map(([name, change]) => {
      const before = serviceNamed(declared, name).resources;
      return { service: name, before, after: resourcesAfter(before, change) };
    });
    const availability = await this.#availabilityAfter(data.consoleSettings!.sdl, changes, context);
    if (availability?.providersAbleToBid === 0) throw new AssistantProposalWithheldError({ ...availability });

    return {
      type: "redeploy_with_resources",
      tier: "deep_link",
      dseq,
      reason,
      services: changes,
      providersAbleToBid: availability?.providersAbleToBid ?? null
    };
  }

  async #availabilityAfter(sdl: string, changes: Parameters<typeof sdlWithResources>[1], context: ProposalContext): Promise<SdlAvailability | null> {
    const changedSdl = sdlWithResources(sdl, changes);
    return changedSdl ? await this.bidTools.checkAvailability(changedSdl, { isTrialing: context.isTrialing === true }) : null;
  }

  async #addRuntimeHours({ dseq, hours }: ProposalArguments<"add_runtime_hours">): Promise<AssistantActionOf<"add_runtime_hours">> {
    const { data } = await this.deploymentSettingController.findV2({ dseq });
    if (data.runtimeLimitHours === null) throw new AssistantToolError("This deployment has no runtime limit, so it already runs until it is closed.");

    return {
      type: "add_runtime_hours",
      tier: "confirm",
      dseq,
      hours,
      currentLimitHours: data.runtimeLimitHours,
      newLimitHours: data.runtimeLimitHours + hours,
      runtimeEndsAt: data.runtimeEndsAt
    };
  }

  async #currentRuntimeLimit(dseq: string): Promise<number> {
    const { data } = await this.deploymentSettingController.findV2({ dseq });
    if (data.runtimeLimitHours === null) throw new AssistantToolError("This deployment has no runtime limit to remove.");

    return data.runtimeLimitHours;
  }

  async #closeDeployment({ dseq, reason, reasonDetails }: ProposalArguments<"close_deployment">): Promise<AssistantActionOf<"close_deployment">> {
    const data = await this.#activeDeployment(dseq);
    return { type: "close_deployment", tier: "destructive", dseq, name: data.name, reason, reasonDetails: reasonDetails ?? null };
  }

  async #deployment(dseq: string) {
    return (await this.deploymentController.findByDseq(dseq)).data;
  }

  async #activeDeployment(dseq: string) {
    const data = await this.#deployment(dseq);
    if (data.deployment.state !== "active") throw new AssistantToolError(`Deployment ${dseq} is ${data.deployment.state}, not active.`);

    return data;
  }

  async #deploymentWithServices(dseq: string) {
    const data = await this.#activeDeployment(dseq);
    const parsed = data.consoleSettings ? this.sdlService.parse(data.consoleSettings.sdl) : null;
    const declared = parsed?.ok ? summarizeSdl(parsed.value) : null;
    if (!declared) throw new AssistantToolError(`Console holds no readable SDL for deployment ${dseq}, so it cannot be changed from here.`);

    return { data, declared };
  }
}

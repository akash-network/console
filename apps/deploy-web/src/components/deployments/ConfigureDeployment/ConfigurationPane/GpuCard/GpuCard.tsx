import type { FC, ReactNode } from "react";
import { useCallback, useId, useMemo, useState } from "react";
import { useController, useFieldArray, useFormContext, useWatch } from "react-hook-form";
import {
  Button,
  CollapsibleCard,
  CustomTooltip,
  Field,
  FieldContent,
  FieldError,
  FieldLabel,
  QuantityStepper,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  useFieldError
} from "@akashnetwork/ui/components";
import { ArrowRightIcon, GpuIcon, LockIcon, MessageSquareIcon, PlusIcon, TrashIcon, TriangleAlertIcon, XIcon } from "lucide-react";

import { describeGpuSetup } from "@src/components/gpu-alerts/describeGpuSetup/describeGpuSetup";
import { useNotifyMe } from "@src/components/gpu-alerts/useNotifyMe/useNotifyMe";
import { WaitingForGpu } from "@src/components/gpu-alerts/WaitingForGpu/WaitingForGpu";
import { answersForGpuModel } from "@src/components/gpu-requests/gpuQuoteDraft/gpuQuoteDraft";
import { GpuQuoteRequestFlow } from "@src/components/gpu-requests/GpuQuoteRequestFlow/GpuQuoteRequestFlow";
import type { SearchableSelectOption } from "@src/components/shared/SearchableSelect/SearchableSelect";
import { SearchableSelect } from "@src/components/shared/SearchableSelect/SearchableSelect";
import { useServices } from "@src/context/ServicesProvider";
import { useGpuModels } from "@src/queries/useGpuQuery";
import type { AvailableGpuVendor } from "@src/queries/usePlacementOptions";
import { usePlacementOptions } from "@src/queries/usePlacementOptions";
import type { ScreenedProviderCount } from "@src/queries/useScreenedProviders";
import type { SdlBuilderFormValuesType } from "@src/types";
import type { GpuVendor } from "@src/types/gpu";
import type { PinnedGpu } from "@src/utils/akash/gpu";
import {
  findMaxNodeFreeUnits,
  findUnavailableGpuModels,
  gpuVendors as fallbackVendors,
  listGpuInterfaceOptions,
  listGpuMemoryOptions,
  narrowFallbackVendors,
  narrowGpuVendorsToAvailable,
  prioritizeGpuModels,
  withPinnedGpu
} from "@src/utils/akash/gpu";
import { validationConfig } from "@src/utils/akash/units";
import { describeGpuAvailability, describeNotBiddingProviders } from "@src/utils/providerUtils";
import { defaultGpuModel } from "@src/utils/sdl/data";
import { describeQuotePrefill } from "../../HardwareRequestDialog/currentConfiguration";
import { gpuTooltip } from "../cardTooltips";
import { GpuInterconnectFields } from "../GpuInterconnectFields/GpuInterconnectFields";
import { SELECT_TRUNCATE_VALUE } from "../selectStyles";
import { UnlockGpusButton } from "../UnlockGpusButton/UnlockGpusButton";
import { useServiceGpu } from "../useServiceGpu/useServiceGpu";
import type { ScreenedGpuModel } from "./useScreenedGpuModelCounts/useScreenedGpuModelCounts";
import { useScreenedGpuModelCounts, useScreenedNoGpuCount } from "./useScreenedGpuModelCounts/useScreenedGpuModelCounts";
import { summarizeGpu } from "./gpuSummary";

export const DEPENDENCIES = {
  CollapsibleCard,
  useGpuModels,
  usePlacementOptions,
  useFieldError,
  useServices,
  GpuModelFields,
  GpuInterconnectFields,
  GpuQuoteRequestFlow,
  useScreenedGpuModelCounts,
  useScreenedNoGpuCount,
  CustomTooltip,
  useNotifyMe
};

type Props = {
  serviceIndex: number;
  /** While the pane is locked every GPU input is disabled so the configured GPU stays viewable but read-only. */
  locked?: boolean;
  /** Returns whether a GPU model is blocked for the current (trial) user; blocked models lock in the model picker. */
  isBlockedModel?: (vendor?: string | null, model?: string | null) => boolean;
  /** The trial can't use any GPU, so the card offers credits and a way to drop the GPU instead of the pickers. */
  isGpuLocked?: boolean;
  /** A trial wallet can't opt into the GPU interconnect. */
  isInterconnectTrialBlocked?: boolean;
  onUnlock?: () => void;
  onUnlockInterconnect?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

type ModelFieldsSharedProps = Omit<GpuModelFieldsProps, "gpuIndex" | "isGpuOn" | "countField" | "capacityWarning" | "onModelPick" | "onRemove">;

/** A GPU count of 0 means no GPU, so the first model picker and the count stay visible while the rest of the GPU settings wait for a count. */
export const GpuCard: FC<Props> = ({
  serviceIndex,
  locked = false,
  isBlockedModel = () => false,
  isGpuLocked = false,
  isInterconnectTrialBlocked = false,
  onUnlock,
  onUnlockInterconnect,
  dependencies: d = DEPENDENCIES
}) => {
  const { control, getValues } = useFormContext<SdlBuilderFormValuesType>();
  const [requestedGpuModel, setRequestedGpuModel] = useState<string | null>(null);
  const { data: gpuCatalog, isLoading: isLoadingModels, isError: isModelsError } = d.useGpuModels();
  const { data: placementOptions } = d.usePlacementOptions();
  const availableVendors = narrowGpuVendorsToAvailable(gpuCatalog, placementOptions?.gpus);
  const serviceGpu = useServiceGpu(serviceIndex);
  const [hasGpu, gpu, watchedModels] = useWatch({
    control,
    name: [`services.${serviceIndex}.profile.hasGpu`, `services.${serviceIndex}.profile.gpu`, `services.${serviceIndex}.profile.gpuModels`]
  });
  const { fields, append, remove } = useFieldArray({ control, name: `services.${serviceIndex}.profile.gpuModels`, keyName: "id" });
  const isGpuOn = serviceGpu.count > 0;

  const hasReachedModelLimit = fields.length >= validationConfig.maxGpuAmount;
  const addAlternativeModel = useCallback(() => {
    if (fields.length >= validationConfig.maxGpuAmount) return;
    append({ ...defaultGpuModel }, { shouldFocus: false });
  }, [append, fields.length]);

  const sharedModelProps: ModelFieldsSharedProps = {
    serviceIndex,
    gpuVendors: availableVendors,
    gpuCatalog,
    availableGpus: placementOptions?.gpus,
    isLoading: isLoadingModels,
    isError: isModelsError && !availableVendors,
    isBlockedModel,
    onUnlock,
    onRequestGpu: setRequestedGpuModel,
    locked,
    dependencies: d
  };
  const countField = (
    <GpuCountField serviceIndex={serviceIndex} locked={locked} count={serviceGpu.count} onCountChange={serviceGpu.setCount} dependencies={d} />
  );
  const maxNodeFreeUnits = findMaxNodeFreeUnits(placementOptions?.gpus, watchedModels ?? []);
  const capacityWarning = maxNodeFreeUnits !== undefined && serviceGpu.count > maxNodeFreeUnits && (
    <GpuCapacityWarning count={serviceGpu.count} maxNodeFreeUnits={maxNodeFreeUnits} />
  );

  return (
    <>
      <d.CollapsibleCard
        locked={locked}
        title="GPU"
        icon={<GpuIcon className="h-4 w-4" />}
        infoTooltip={gpuTooltip}
        summary={summarizeGpu({ hasGpu, gpu, gpuModels: watchedModels }, gpuCatalog)}
        summaryVisibility="always"
      >
        <fieldset disabled={locked} className="flex flex-col gap-4 border-0 p-0">
          <p className="text-sm text-muted-foreground">Add accelerators for inference, training or rendering.</p>

          {isGpuLocked ? (
            <LockedGpuNotice isGpuOn={isGpuOn} onRemoveGpu={() => serviceGpu.setCount(0)} onUnlock={onUnlock} />
          ) : fields.length > 0 ? (
            <d.GpuModelFields
              {...sharedModelProps}
              key={fields[0].id}
              gpuIndex={0}
              isGpuOn={isGpuOn}
              countField={countField}
              capacityWarning={capacityWarning}
              onModelPick={serviceGpu.enable}
            />
          ) : (
            <FirstGpuModelPicker {...sharedModelProps} countField={countField} capacityWarning={capacityWarning} onPick={serviceGpu.pickFirstModel} />
          )}

          {isGpuOn &&
            !isGpuLocked &&
            fields
              .slice(1)
              .map((field, offset) => (
                <d.GpuModelFields {...sharedModelProps} key={field.id} gpuIndex={offset + 1} isGpuOn onRemove={() => remove(offset + 1)} />
              ))}

          {isGpuOn && !locked && !isGpuLocked && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={addAlternativeModel}
              disabled={hasReachedModelLimit}
              className="gap-1.5 self-start text-muted-foreground"
            >
              <PlusIcon className="h-4 w-4" />
              Add another model
            </Button>
          )}

          {!isGpuLocked && (
            <d.GpuInterconnectFields serviceIndex={serviceIndex} locked={locked} isTrialBlocked={isInterconnectTrialBlocked} onUnlock={onUnlockInterconnect} />
          )}
        </fieldset>
      </d.CollapsibleCard>

      {requestedGpuModel !== null && (
        <d.GpuQuoteRequestFlow
          source="gpu_menu"
          configuration={describeQuotePrefill(getValues(), serviceIndex, gpuCatalog)}
          initialAnswers={answersForGpuModel(requestedGpuModel)}
          onClose={() => setRequestedGpuModel(null)}
        />
      )}
    </>
  );
};

function LockedGpuNotice({ isGpuOn, onRemoveGpu, onUnlock }: { isGpuOn: boolean; onRemoveGpu: () => void; onUnlock?: () => void }) {
  return (
    <div role="status" className="flex flex-col gap-3 rounded-md border border-border bg-muted/40 px-3 py-3">
      <p className="flex items-start gap-2 text-sm text-foreground">
        <LockIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span>
          GPUs aren&apos;t included in your free trial.{" "}
          {isGpuOn ? "Add credits to deploy on a GPU, or remove the GPU to deploy on CPU." : "Add credits to deploy on any GPU."}
        </span>
      </p>
      <div className="flex flex-wrap gap-2">
        <UnlockGpusButton
          prominent
          onUnlock={onUnlock}
          label="Unlock GPUs"
          explanation="GPUs aren't included in your free trial. Add credits to unlock every GPU, along with longer runtimes and the full Console."
        />
        {isGpuOn && (
          <Button type="button" variant="outline" size="sm" onClick={onRemoveGpu}>
            Remove GPU
          </Button>
        )}
      </div>
    </div>
  );
}

const GpuCountField: FC<{
  serviceIndex: number;
  locked?: boolean;
  count: number;
  onCountChange: (count: number) => void;
  dependencies: typeof DEPENDENCIES;
}> = ({ serviceIndex, locked = false, count, onCountChange, dependencies: d }) => {
  const { analyticsService } = d.useServices();
  const { error: gpuError } = d.useFieldError(`services.${serviceIndex}.profile.gpu`);
  const errorId = useId();

  function changeGpuCount(next: number) {
    analyticsService.track("configure_gpu_count_changed", { category: "deployments", count: next });
    onCountChange(next);
  }

  return (
    <Field className="gap-2">
      <FieldLabel>GPUs</FieldLabel>
      <FieldContent>
        <QuantityStepper
          label="GPUs"
          value={count}
          min={0}
          max={validationConfig.maxGpuAmount}
          aria-describedby={gpuError ? errorId : undefined}
          disabled={locked}
          onChange={changeGpuCount}
        />
        <FieldError id={errorId}>{gpuError}</FieldError>
      </FieldContent>
    </Field>
  );
};

/** All GPUs of one replica must sit on a single node, so a count above the largest free slice gets no bid however many GPUs are free in total. */
function GpuCapacityWarning({ count, maxNodeFreeUnits }: { count: number; maxNodeFreeUnits: number }) {
  return (
    <p role="status" className="flex items-start gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm text-muted-foreground">
      <TriangleAlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
      <span>{describeNodeCapacity(count, maxNodeFreeUnits)}</span>
    </p>
  );
}

function describeNodeCapacity(count: number, maxNodeFreeUnits: number): string {
  if (maxNodeFreeUnits === 0) return "No node has these GPUs free right now.";
  return `No single node has ${count} of these GPUs free right now. The most one node can offer is ${maxNodeFreeUnits}.`;
}

type GpuModelFieldsProps = {
  serviceIndex: number;
  gpuIndex: number;
  gpuVendors: GpuVendor[] | undefined;
  gpuCatalog?: GpuVendor[];
  availableGpus?: AvailableGpuVendor[];
  isLoading?: boolean;
  isError?: boolean;
  /** Returns whether a `vendor`/`model` is blocked for the current (trial) user; blocked models lock in the picker. */
  isBlockedModel: (vendor?: string | null, model?: string | null) => boolean;
  /** Opens the add-credits (unlock) sheet, offered when the picked vendor exposes any blocked model. */
  onUnlock?: () => void;
  onRequestGpu: (gpuModel: string) => void;
  /** While the pane is locked every input is disabled so the configured GPU stays viewable but read-only. */
  locked?: boolean;
  /** The vendor, memory and interface of the first model wait for a GPU count. */
  isGpuOn: boolean;
  /** Rendered beside the first model's picker. */
  countField?: ReactNode;
  /** Rendered below the first model's picker and count. */
  capacityWarning?: ReactNode;
  /** Runs on every pick, including a re-pick of the current model, so picking a model while the GPU is off turns it on. */
  onModelPick?: () => void;
  onRemove?: () => void;
  dependencies?: typeof DEPENDENCIES;
};

/** A spinner or error message stands in for the selects while the GPU catalog loads or fails, so they never sit disabled without explanation. */
function GpuModelFields({
  serviceIndex,
  gpuIndex,
  gpuVendors,
  gpuCatalog,
  availableGpus,
  isLoading,
  isError,
  isBlockedModel,
  onUnlock,
  onRequestGpu,
  locked = false,
  isGpuOn,
  countField,
  capacityWarning,
  onModelPick,
  onRemove,
  dependencies: d = DEPENDENCIES
}: GpuModelFieldsProps) {
  const { control, setValue } = useFormContext<SdlBuilderFormValuesType>();
  const { analyticsService } = d.useServices();
  const basePath = `services.${serviceIndex}.profile.gpuModels.${gpuIndex}` as const;

  const vendor = useController({ control, name: `${basePath}.vendor` });
  const name = useController({ control, name: `${basePath}.name` });
  const memory = useController({ control, name: `${basePath}.memory` });
  const gpuInterface = useController({ control, name: `${basePath}.interface` });

  const choices = useGpuModelOptions({
    gpuVendors,
    gpuCatalog,
    availableGpus,
    isBlockedModel,
    pinned: { vendor: vendor.field.value, name: name.field.value, memory: memory.field.value, interface: gpuInterface.field.value }
  });

  const selectGpuVendor = useCallback(
    (value: string) => {
      vendor.field.onChange(value);
      setValue(`${basePath}.name`, "", { shouldValidate: true, shouldDirty: true });
      setValue(`${basePath}.memory`, "", { shouldValidate: true, shouldDirty: true });
      setValue(`${basePath}.interface`, "", { shouldValidate: true, shouldDirty: true });
    },
    [vendor.field, setValue, basePath]
  );

  /** A provider bids only on a GPU key it advertises verbatim, so memory and interface stay unpinned until the user asks for them. */
  const selectModel = useCallback(
    (value: string) => {
      onModelPick?.();
      if (value === name.field.value) {
        return;
      }
      name.field.onChange(value);
      memory.field.onChange("");
      gpuInterface.field.onChange("");
      if (value) {
        analyticsService.track("configure_gpu_type_selected", { category: "deployments", model: value, vendor: vendor.field.value });
      }
    },
    [onModelPick, name.field, memory.field, gpuInterface.field, analyticsService, vendor.field.value]
  );

  const isCatalogReady = !isLoading && !isError;

  const vendorField = isGpuOn && choices.showVendor && (
    <Field className="gap-2">
      <FieldLabel>Vendor</FieldLabel>
      <FieldContent>
        <Select value={vendor.field.value || ""} onValueChange={selectGpuVendor} disabled={locked}>
          <SelectTrigger aria-label="GPU vendor" className={`h-9 ${SELECT_TRUNCATE_VALUE}`}>
            <SelectValue placeholder="Select" />
          </SelectTrigger>
          <SelectContent>
            {choices.vendorOptions.map(option => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldContent>
    </Field>
  );

  const modelField = (
    <GpuModelControl
      serviceIndex={serviceIndex}
      isLoading={isLoading}
      isError={isError}
      value={name.field.value || ""}
      onChange={selectModel}
      onRequestGpu={onRequestGpu}
      choices={choices}
      disabled={locked}
      emptyTriggerLabel={isGpuOn ? undefined : "Select"}
      useScreenedGpuModelCounts={d.useScreenedGpuModelCounts}
      useScreenedNoGpuCount={d.useScreenedNoGpuCount}
      CustomTooltip={d.CustomTooltip}
      useNotifyMe={d.useNotifyMe}
    />
  );

  const pinFields = isGpuOn && isCatalogReady && (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3">
      <Field className="gap-2">
        <FieldLabel>Memory</FieldLabel>
        <FieldContent>
          <ClearableSelect clearLabel="Clear GPU memory" onClear={!locked && memory.field.value ? () => memory.field.onChange("") : undefined}>
            <Select value={memory.field.value || ""} onValueChange={memory.field.onChange} disabled={locked || !choices.selectedModel}>
              <SelectTrigger aria-label="GPU memory" className={`h-9 ${SELECT_TRUNCATE_VALUE}`}>
                <SelectValue placeholder="Select" />
              </SelectTrigger>
              <SelectContent>
                {choices.memorySizes.map(size => (
                  <SelectItem key={size} value={size}>
                    {size}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ClearableSelect>
        </FieldContent>
      </Field>

      <Field className="gap-2">
        <FieldLabel>Interface</FieldLabel>
        <FieldContent>
          <ClearableSelect clearLabel="Clear GPU interface" onClear={!locked && gpuInterface.field.value ? () => gpuInterface.field.onChange("") : undefined}>
            <Select value={gpuInterface.field.value || ""} onValueChange={gpuInterface.field.onChange} disabled={locked || !choices.selectedModel}>
              <SelectTrigger aria-label="GPU interface" className={`h-9 ${SELECT_TRUNCATE_VALUE}`}>
                <SelectValue placeholder="Select" />
              </SelectTrigger>
              <SelectContent>
                {choices.interfaces.map(option => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ClearableSelect>
        </FieldContent>
      </Field>
    </div>
  );

  const unlockButton = isCatalogReady && choices.hasBlockedModel && <UnlockGpusButton onUnlock={onUnlock} />;

  if (gpuIndex === 0) {
    return (
      <div className="flex flex-col gap-3">
        {vendorField ? (
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] items-end gap-3">
            {vendorField}
            {modelField}
            {countField}
          </div>
        ) : (
          <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
            {modelField}
            {countField}
          </div>
        )}
        {capacityWarning}
        {pinFields}
        {unlockButton}
      </div>
    );
  }

  return (
    <div role="group" aria-label={`Alternative model ${gpuIndex}`} className="flex flex-col gap-3 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium uppercase text-muted-foreground">Alternative model {gpuIndex}</span>
        {onRemove && (
          <Button
            size="icon"
            type="button"
            variant="ghost"
            className="h-6 w-6"
            aria-label={`Remove alternative model ${gpuIndex}`}
            disabled={locked}
            onClick={onRemove}
          >
            <TrashIcon className="h-4 w-4" />
          </Button>
        )}
      </div>
      {vendorField ? (
        <div className="grid grid-cols-2 items-end gap-3">
          {vendorField}
          {modelField}
        </div>
      ) : (
        modelField
      )}
      {pinFields}
      {unlockButton}
    </div>
  );
}

type FirstGpuModelPickerProps = ModelFieldsSharedProps & {
  countField: ReactNode;
  capacityWarning: ReactNode;
  onPick: (name: string) => void;
};

/** Stands in for the first model while the service has no GPU entry, writing the whole entry on a pick so nothing registers a partial one. */
function FirstGpuModelPicker({
  serviceIndex,
  gpuVendors,
  gpuCatalog,
  availableGpus,
  isLoading,
  isError,
  isBlockedModel,
  onUnlock,
  onRequestGpu,
  locked = false,
  countField,
  capacityWarning,
  onPick,
  dependencies: d = DEPENDENCIES
}: FirstGpuModelPickerProps) {
  const choices = useGpuModelOptions({
    gpuVendors,
    gpuCatalog,
    availableGpus,
    isBlockedModel,
    pinned: { vendor: defaultGpuModel.vendor }
  });

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
        <GpuModelControl
          serviceIndex={serviceIndex}
          isLoading={isLoading}
          isError={isError}
          value=""
          onChange={onPick}
          onRequestGpu={onRequestGpu}
          choices={choices}
          disabled={locked}
          emptyTriggerLabel="Select"
          useScreenedGpuModelCounts={d.useScreenedGpuModelCounts}
          useScreenedNoGpuCount={d.useScreenedNoGpuCount}
          CustomTooltip={d.CustomTooltip}
          useNotifyMe={d.useNotifyMe}
        />
        {countField}
      </div>
      {capacityWarning}
      {!isLoading && !isError && choices.hasBlockedModel && <UnlockGpusButton onUnlock={onUnlock} />}
    </div>
  );
}

type GpuModelControlProps = {
  serviceIndex: number;
  isLoading?: boolean;
  isError?: boolean;
  value: string;
  onChange: (value: string) => void;
  onRequestGpu: (gpuModel: string) => void;
  choices: GpuModelChoices;
  disabled: boolean;
  emptyTriggerLabel?: string;
  useScreenedGpuModelCounts: typeof DEPENDENCIES.useScreenedGpuModelCounts;
  useScreenedNoGpuCount: typeof DEPENDENCIES.useScreenedNoGpuCount;
  CustomTooltip: typeof DEPENDENCIES.CustomTooltip;
  useNotifyMe: typeof DEPENDENCIES.useNotifyMe;
};

function GpuModelControl({
  serviceIndex,
  isLoading,
  isError,
  value,
  onChange,
  onRequestGpu,
  choices,
  disabled,
  emptyTriggerLabel,
  useScreenedGpuModelCounts,
  useScreenedNoGpuCount,
  CustomTooltip,
  useNotifyMe
}: GpuModelControlProps) {
  const [isOpen, setIsOpen] = useState(false);
  const notifyMe = useNotifyMe();
  const { control } = useFormContext<SdlBuilderFormValuesType>();
  const gpuCount = Math.max(1, useWatch({ control, name: `services.${serviceIndex}.profile.gpu` }) ?? 1);
  const noGpuCount = useScreenedNoGpuCount(serviceIndex, isOpen && notifyMe.isEnabled);
  const isGpuWhyNothingFits = (noGpuCount ?? 0) > 0;
  const notifiableVendor = notifyMe.isEnabled && isGpuWhyNothingFits && choices.vendor === "nvidia" ? choices.vendor : undefined;
  const screened = useScreenedModelOptions({ serviceIndex, choices, isOpen, useScreenedGpuModelCounts, CustomTooltip });

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-1">
        <Spinner size="small" />
        <span className="text-sm text-muted-foreground">Loading GPU models...</span>
      </div>
    );
  }

  if (isError) {
    return <p className="py-1 text-sm text-destructive">Failed to load GPU models. You can still deploy without specifying a model.</p>;
  }

  return (
    <Field className="gap-2">
      <FieldLabel>GPU model</FieldLabel>
      <FieldContent>
        <SearchableSelect
          value={value}
          onChange={onChange}
          onOpenChange={setIsOpen}
          options={screened.modelOptions}
          unavailableOptions={screened.unavailableModelOptions}
          ariaLabel="GPU model"
          searchLabel="Search GPU models"
          searchPlaceholder="Search GPUs..."
          notFoundMessage="No models found."
          optionsHeading={choices.isAvailabilityKnown ? { label: "Available", hintLabel: <AvailabilityColumnLabels /> } : { label: "All models" }}
          unavailableHeading="Others"
          renderUnavailableAction={
            notifiableVendor ? option => <NotifyMeAction option={option} vendor={notifiableVendor} gpuCount={gpuCount} notifyMe={notifyMe} /> : undefined
          }
          emptyOption={{
            value: "",
            disabled: choices.anyModelBlocked,
            label: choices.anyModelBlocked ? (
              <span className="flex items-center gap-1.5">
                Any GPU
                <LockIcon className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Requires credits" />
              </span>
            ) : (
              "Any GPU"
            ),
            hint: screened.anyModelHint
          }}
          emptyTriggerLabel={emptyTriggerLabel}
          renderValue={modelName => choices.listedModels.find(model => model.name === modelName)?.displayName ?? modelName}
          renderFooter={(search, { close }) => (
            <GpuRequestLink
              isReservingCapacity={notifyMe.isEnabled}
              onClick={() => {
                close();
                onRequestGpu(search.trim());
              }}
            />
          )}
          disabled={disabled || choices.listedModels.length === 0}
          triggerClassName="h-9"
          contentClassName="w-[max(var(--radix-popover-trigger-width),22rem)]"
        />
      </FieldContent>
    </Field>
  );
}

function NotifyMeAction({
  option,
  vendor,
  gpuCount,
  notifyMe
}: {
  option: SearchableSelectOption;
  vendor: string;
  gpuCount: number;
  notifyMe: ReturnType<typeof DEPENDENCIES.useNotifyMe>;
}) {
  const setup = { vendor, model: option.value, gpuCount };
  const waiting = notifyMe.findEntry(setup);
  const joinWithCurrentCount = () => notifyMe.notify(setup, "gpu_menu");

  if (waiting) {
    return (
      <WaitingForGpu
        placeInLine={waiting.placeInLine}
        waitingGpuCount={waiting.gpuCount}
        gpuCount={gpuCount}
        isPending={notifyMe.isPending}
        onSwitch={joinWithCurrentCount}
        isCompact
      />
    );
  }

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 shrink-0 px-2 text-xs"
      aria-label={`Notify me about ${describeGpuSetup(setup)}`}
      disabled={notifyMe.isPending}
      onClick={joinWithCurrentCount}
    >
      Notify me
    </Button>
  );
}

function GpuRequestLink({ isReservingCapacity, onClick }: { isReservingCapacity: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
    >
      <MessageSquareIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {isReservingCapacity ? (
        <span>
          Need dedicated capacity? <span className="font-medium text-foreground">Reserve it</span>
        </span>
      ) : (
        <span>
          Looking for a GPU that isn&apos;t listed? <span className="font-medium text-foreground">Request it</span>
        </span>
      )}
      <ArrowRightIcon className="ml-auto h-4 w-4 shrink-0" aria-hidden="true" />
    </button>
  );
}

/** The column labels and every row's counts share these widths, so each count lines up under its label. */
const AVAILABILITY_COLUMNS = "grid grid-cols-[5.5rem_3rem] justify-items-end";

function AvailabilityColumnLabels() {
  return (
    <span className={AVAILABILITY_COLUMNS}>
      <span>Providers</span>
      <span>GPUs</span>
    </span>
  );
}

type AvailabilityHintProps = {
  providerCount: number | null;
  gpuCount: number | null;
  /** Flags only a model none of whose providers bid on recent deployments, so a few silent ones among many never deter. */
  bidsUnlikely?: boolean;
  CustomTooltip?: typeof DEPENDENCIES.CustomTooltip;
};

function AvailabilityHint({ providerCount, gpuCount, bidsUnlikely = false, CustomTooltip }: AvailabilityHintProps) {
  if (providerCount === null) {
    return (
      <span className={AVAILABILITY_COLUMNS}>
        <span aria-hidden="true" className="font-mono">
          …
        </span>
        <span aria-hidden="true" className="font-mono">
          …
        </span>
        <span className="sr-only">Checking</span>
      </span>
    );
  }

  const unlikelyBids = bidsUnlikely ? `Bids are unlikely. ${describeNotBiddingProviders(providerCount, providerCount)}.` : null;

  return (
    <span className={AVAILABILITY_COLUMNS}>
      <span aria-hidden="true" className="flex items-center gap-1 font-mono">
        {unlikelyBids && CustomTooltip && (
          <CustomTooltip title={unlikelyBids} className="max-w-[300px] p-3 text-xs">
            <TriangleAlertIcon className="h-3 w-3 text-warning" />
          </CustomTooltip>
        )}
        {providerCount}
      </span>
      <span aria-hidden="true" className="font-mono">
        {gpuCount ?? "–"}
      </span>
      <span className="sr-only">
        {describeGpuAvailability(providerCount, gpuCount)}
        {unlikelyBids && `. ${unlikelyBids}`}
      </span>
    </span>
  );
}

const NOTHING_TO_SCREEN: ScreenedGpuModel[] = [];

type ScreenedModelOptionsInput = {
  serviceIndex: number;
  choices: GpuModelChoices;
  isOpen: boolean;
  useScreenedGpuModelCounts: typeof DEPENDENCIES.useScreenedGpuModelCounts;
  CustomTooltip: typeof DEPENDENCIES.CustomTooltip;
};

/** Screens only while the picker is open, and moves a model no provider could host this configuration with among the unavailable ones. */
function useScreenedModelOptions({ serviceIndex, choices, isOpen, useScreenedGpuModelCounts, CustomTooltip }: ScreenedModelOptionsInput) {
  const screenedModels = isOpen ? choices.screenedModels : NOTHING_TO_SCREEN;
  const counts = useScreenedGpuModelCounts(serviceIndex, screenedModels);
  const countByName = new Map(screenedModels.map((model, index) => [model.name, counts[index]]));
  const isScreenedOut = (option: SearchableSelectOption) => countByName.get(option.value)?.count === 0;
  const withScreenedHint = (option: SearchableSelectOption): SearchableSelectOption => ({
    ...option,
    hint: screenedHint(countByName.get(option.value), CustomTooltip)
  });

  return {
    anyModelHint: screenedHint(countByName.get(""), CustomTooltip),
    modelOptions: choices.modelOptions.filter(option => !isScreenedOut(option)).map(withScreenedHint),
    unavailableModelOptions: [...choices.modelOptions.filter(isScreenedOut).map(withScreenedHint), ...choices.unavailableModelOptions]
  };
}

function screenedHint(screened: ScreenedProviderCount | undefined, CustomTooltip: typeof DEPENDENCIES.CustomTooltip) {
  return (
    screened && (
      <AvailabilityHint
        providerCount={screened.count}
        gpuCount={screened.gpuCount}
        bidsUnlikely={!!screened.notBiddingCount && screened.notBiddingCount === screened.count}
        CustomTooltip={CustomTooltip}
      />
    )
  );
}

type GpuModelChoices = ReturnType<typeof useGpuModelOptions>;

type GpuModelOptionsInput = {
  gpuVendors: GpuVendor[] | undefined;
  gpuCatalog?: GpuVendor[];
  availableGpus?: AvailableGpuVendor[];
  isBlockedModel: (vendor?: string | null, model?: string | null) => boolean;
  pinned: PinnedGpu;
};

function useGpuModelOptions({ gpuVendors, gpuCatalog, availableGpus, isBlockedModel, pinned }: GpuModelOptionsInput) {
  const { vendor, name, memory, interface: gpuInterface } = pinned;

  const offeredVendors = useMemo(
    () => withPinnedGpu(narrowFallbackVendors(gpuVendors, availableGpus, vendor), { vendor, name, memory, interface: gpuInterface }),
    [gpuVendors, availableGpus, vendor, name, memory, gpuInterface]
  );

  const vendorOptions = useMemo(
    () =>
      offeredVendors
        ? offeredVendors.map(offered => ({ value: offered.name, label: offered.displayName ?? offered.name }))
        : fallbackVendors.map(fallback => ({ value: fallback.value, label: fallback.label })),
    [offeredVendors]
  );
  /** The vendor question has a single answer while one vendor is available, so the step only appears when this entry needs it. */
  const showVendor = vendorOptions.length !== 1 || vendor !== vendorOptions[0].value;
  const offeredVendor = offeredVendors?.find(offered => offered.name === vendor);
  const vendorLabel = offeredVendor?.displayName ?? vendor?.toUpperCase() ?? "";
  const models = useMemo(() => offeredVendor?.models ?? [], [offeredVendor]);
  const unavailableModels = useMemo(() => findUnavailableGpuModels(gpuCatalog, availableGpus, { vendor, name }), [gpuCatalog, availableGpus, vendor, name]);
  const selectableModels = useMemo(
    () => models.filter(model => !unavailableModels.some(unavailableModel => unavailableModel.name === model.name)),
    [models, unavailableModels]
  );
  const listedModels = useMemo(() => [...selectableModels, ...unavailableModels], [selectableModels, unavailableModels]);
  const selectedModel = useMemo(() => models.find(model => model.name === name), [models, name]);
  const memorySizes = useMemo(() => listGpuMemoryOptions(selectedModel, { memory, interface: gpuInterface }), [selectedModel, memory, gpuInterface]);
  const interfaces = useMemo(() => listGpuInterfaceOptions(selectedModel, { memory, interface: gpuInterface }), [selectedModel, memory, gpuInterface]);

  /**
   * On a trial, "Any GPU" is locked too (not just specific blocked models): it only draws a usable bid if an
   * allowed-model provider happens to bid, otherwise the deployment spins with no explanation (CON-660). The
   * predicate treats the empty model as blocked when the vendor exposes any blocked model.
   */
  const anyModelBlocked = isBlockedModel(vendor, "");
  const isAvailabilityKnown = !!availableGpus?.length;
  const screenedModels = useMemo<ScreenedGpuModel[]>(
    () => (isAvailabilityKnown && vendor ? [{ vendor, name: "" }, ...selectableModels.map(model => ({ vendor, name: model.name }))] : NOTHING_TO_SCREEN),
    [isAvailabilityKnown, vendor, selectableModels]
  );

  const modelOptions = useMemo(
    () =>
      prioritizeGpuModels(selectableModels).map((model): SearchableSelectOption => {
        const blocked = isBlockedModel(vendor, model.name);
        const label = model.displayName ?? model.name;
        return {
          value: model.name,
          disabled: blocked,
          keywords: [label, vendorLabel],
          label: (
            <span className="flex items-center gap-1.5">
              {vendorLabel} {label}
              {blocked && <LockIcon className="h-3 w-3 shrink-0 text-muted-foreground" aria-label="Requires credits" />}
            </span>
          )
        };
      }),
    [selectableModels, isBlockedModel, vendor, vendorLabel]
  );

  const unavailableModelOptions = useMemo(
    () =>
      prioritizeGpuModels(unavailableModels).map((model): SearchableSelectOption => {
        const label = model.displayName ?? model.name;
        return {
          value: model.name,
          keywords: [label, vendorLabel],
          label: `${vendorLabel} ${label}`,
          hint: <AvailabilityHint providerCount={0} gpuCount={0} />
        };
      }),
    [unavailableModels, vendorLabel]
  );

  const hasBlockedModel = selectableModels.some(model => isBlockedModel(vendor, model.name));

  return {
    vendor,
    isAvailabilityKnown,
    vendorOptions,
    showVendor,
    listedModels,
    selectedModel,
    memorySizes,
    interfaces,
    anyModelBlocked,
    screenedModels,
    modelOptions,
    unavailableModelOptions,
    hasBlockedModel
  };
}

type ClearableSelectProps = {
  /** When set, a clear button is overlaid on the trigger (before the chevron). */
  onClear?: () => void;
  clearLabel: string;
  children: React.ReactNode;
};

/**
 * Overlays a clear button on a Select's trigger without nesting a button inside
 * it (which would be invalid markup and break the combobox). The button sits
 * absolutely to the right, before the chevron, and suppresses `pointer-down` so
 * clicking it doesn't open the Select (Radix opens the trigger on pointer-down).
 */
const ClearableSelect: FC<ClearableSelectProps> = ({ onClear, clearLabel, children }) => (
  <div className="relative">
    {children}
    {onClear && (
      <button
        type="button"
        aria-label={clearLabel}
        className="absolute right-8 top-1/2 flex h-4 w-4 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
        onPointerDown={event => event.preventDefault()}
        onClick={onClear}
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    )}
  </div>
);

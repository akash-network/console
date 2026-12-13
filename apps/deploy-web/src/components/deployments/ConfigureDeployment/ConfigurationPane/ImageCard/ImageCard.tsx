import type { FC } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useController, useFormContext, useFormState, useWatch } from "react-hook-form";
import {
  Button,
  Checkbox,
  CollapsibleCard,
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldLabel,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@akashnetwork/ui/components";
import { BoxIcon, EyeClosedIcon, EyeIcon, MonitorIcon } from "lucide-react";

import { useServices } from "@src/context/ServicesProvider";
import type { ExposeType, SdlBuilderFormValuesType } from "@src/types";
import { CUSTOM_HOST_ID } from "@src/types";
import { DEFAULT_HTTP_PORT, exampleImageServiceOverrides } from "@src/utils/sdl/data";
import { normalizeDockerImage } from "@src/utils/sdl/normalizeDockerImage";
import { isSdlReference } from "@src/utils/sdl/sdlSecrets";
import { takesSshKey } from "@src/utils/sdl/sshKey";
import { isVmImage, SSH_VM_IMAGES } from "@src/utils/sdl/vmImages";
import { HELLO_WORLD_IMAGE, HELLO_WORLD_PORT } from "@src/utils/templates";
import { useImageFieldCue } from "../../ImageFieldCueProvider/ImageFieldCueProvider";
import { dockerImageTooltip, operatingSystemTooltip } from "../cardTooltips";
import { SELECT_TRUNCATE_VALUE } from "../selectStyles";
import { SshPublicKeyField } from "../SshPublicKeyField/SshPublicKeyField";

export const DEPENDENCIES = { CollapsibleCard, SshPublicKeyField, useImageFieldCue, useServices };

type Props = {
  serviceIndex: number;
  /** While locked the Docker image and registry credentials are read-only; the card also shows the lock glyph and dims. */
  locked?: boolean;
  dependencies?: typeof DEPENDENCIES;
};

/** Registry hosts offered for private image credentials. */
export const supportedHosts = [
  { id: "docker.io", label: "Docker Hub" },
  { id: "ghcr.io", label: "GitHub Container Registry" },
  { id: "pkg.dev", label: "Google Artifact Registry" },
  { id: "amazonaws.com", label: "AWS Elastic Container Registry" },
  { id: "azurecr.io", label: "Azure Container Registry" },
  { id: "registry.gitlab.com", label: "GitLab Container Registry" },
  { id: CUSTOM_HOST_ID, label: "Custom Registry" }
];

const defaultCredentials = { host: "docker.io", username: "", password: "" };

const FILLED_IN_FIELD_OPTIONS = { shouldDirty: true, shouldValidate: true } as const;

/** Shown in place of a credential the deployment holds as a secret reference, which has no value to show and is replaced by typing. */
const KEPT_CREDENTIAL_PLACEHOLDER = "Kept from your deployment. Type to replace.";

/**
 * "Docker" card. The container image the deployment runs, pulled to the top of the Configuration
 * column so the one required runtime field is immediately accessible. Edits the Docker image and,
 * behind the "Private registry" toggle, the host/username/password credentials
 * (`hasCredentials`/`credentials`). Checking "Private registry" reveals the credentials fields and
 * seeds defaults; unchecking clears them.
 *
 * A service running a managed SSH-VM image presents as an "Operating System" card instead: the image
 * becomes a distro Select over the managed catalog (the form always stores the real image ref), the
 * required SSH public key sits under it, and the private-registry controls are hidden (the VM images
 * are public) with any credentials cleared. A Docker card shows its own service's SSH public key when
 * that service was loaded with one and no VM service holds the key, since `SSH_PUBKEY` is kept out of the variables card.
 */
export const ImageCard: FC<Props> = ({ serviceIndex, locked = false, dependencies: d = DEPENDENCIES }) => {
  const { control, setValue, formState } = useFormContext<SdlBuilderFormValuesType>();
  const hasCredentials = useController({ control, name: `services.${serviceIndex}.hasCredentials` });
  const image = useWatch({ control, name: `services.${serviceIndex}.image` });
  const isVm = isVmImage(image ?? "");
  const services = useWatch({ control, name: "services" });
  const { defaultValues } = useFormState({ control });
  const seededService = defaultValues?.services?.find(seeded => seeded?.id === services?.[serviceIndex]?.id);
  const showsSshKeyOnDockerCard = !!seededService && takesSshKey(seededService) && !services?.some(service => isVmImage(service.image ?? ""));
  const hasSshKeyError = formState.isSubmitted && !!formState.errors.services?.[serviceIndex]?.sshPubKey;
  const { cue } = d.useImageFieldCue();
  const serviceId = services?.[serviceIndex]?.id;
  const [isOpen, setIsOpen] = useState(true);

  useEffect(
    function clearCredentialsOnVmImage() {
      if (isVm && hasCredentials.field.value) {
        hasCredentials.field.onChange(false);
        setValue(`services.${serviceIndex}.credentials`, undefined, { shouldValidate: true, shouldDirty: true });
      }
    },
    [isVm, hasCredentials.field, setValue, serviceIndex]
  );

  useEffect(
    function openForImageFieldCue() {
      if (cue && cue.serviceId === serviceId) setIsOpen(true);
    },
    [cue, serviceId]
  );

  return (
    <d.CollapsibleCard
      locked={locked}
      open={isOpen}
      onOpenChange={setIsOpen}
      title={isVm ? "Operating System" : "Docker"}
      icon={isVm ? <MonitorIcon className="h-4 w-4" /> : <BoxIcon className="h-4 w-4" />}
      infoTooltip={isVm ? operatingSystemTooltip : dockerImageTooltip}
      className={hasSshKeyError ? "border-destructive dark:border-destructive" : undefined}
    >
      <fieldset disabled={locked} className="flex min-w-0 flex-col gap-4 border-0 p-0">
        {isVm ? (
          <>
            <DistributionField serviceIndex={serviceIndex} />

            <d.SshPublicKeyField serviceIndex={serviceIndex} />
          </>
        ) : (
          <>
            <ImageField
              serviceIndex={serviceIndex}
              hasCredentials={!!hasCredentials.field.value}
              onToggleCredentials={hasCredentials.field.onChange}
              dependencies={d}
            />

            {hasCredentials.field.value && <CredentialsFields serviceIndex={serviceIndex} />}

            {showsSshKeyOnDockerCard && <d.SshPublicKeyField serviceIndex={serviceIndex} scope="service" />}
          </>
        )}
      </fieldset>
    </d.CollapsibleCard>
  );
};

const DistributionField: FC<{ serviceIndex: number }> = ({ serviceIndex }) => {
  const { control } = useFormContext<SdlBuilderFormValuesType>();
  const image = useController({ control, name: `services.${serviceIndex}.image` });

  return (
    <Field className="gap-2">
      <FieldLabel htmlFor={`image-${serviceIndex}`}>
        Distribution <span className="text-destructive">*</span>
      </FieldLabel>
      <FieldContent>
        <Select value={image.field.value} onValueChange={image.field.onChange}>
          <SelectTrigger id={`image-${serviceIndex}`} aria-label="Distribution" className={`h-9 ${SELECT_TRUNCATE_VALUE}`}>
            <SelectValue placeholder="Select" />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(SSH_VM_IMAGES).map(([distro, imageRef]) => (
              <SelectItem key={imageRef} value={imageRef}>
                {distro}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError className="text-muted-foreground">{image.fieldState.error?.message}</FieldError>
      </FieldContent>
    </Field>
  );
};

type ImageFieldProps = {
  serviceIndex: number;
  hasCredentials: boolean;
  onToggleCredentials: (checked: boolean) => void;
  dependencies: typeof DEPENDENCIES;
};

const ImageField: FC<ImageFieldProps> = ({ serviceIndex, hasCredentials, onToggleCredentials, dependencies: d }) => {
  const { control, getValues, setValue, setFocus } = useFormContext<SdlBuilderFormValuesType>();
  const { analyticsService } = d.useServices();
  const { cue, onCueFollowed } = d.useImageFieldCue();
  const imageFieldName = `services.${serviceIndex}.image` as const;
  const image = useController({ control, name: imageFieldName });
  const serviceId = useWatch({ control, name: `services.${serviceIndex}.id` });
  const exposes = useWatch({ control, name: `services.${serviceIndex}.expose` });
  const isExampleImage = image.field.value === HELLO_WORLD_IMAGE;
  const deploysExampleAsIs = isExampleImage && !!exposes?.some(isExamplePortMapping);
  const exampleImageHintId = `image-${serviceIndex}-example-hint`;
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  /** The field the page opened on is not flagged for being left empty before the user has typed in it. */
  const isAwaitingFirstEdit = useRef(false);

  function attachImageInput(input: HTMLInputElement | null) {
    imageInputRef.current = input;
    image.field.ref(input);
  }

  useEffect(
    function followImageFieldCue() {
      if (!cue || cue.serviceId !== serviceId) return;
      if (cue.reason === "refused_submit") imageInputRef.current?.scrollIntoView({ block: "center" });
      isAwaitingFirstEdit.current = cue.reason === "arrival";
      setFocus(imageFieldName);
      onCueFollowed();
    },
    [cue, serviceId, imageFieldName, setFocus, onCueFollowed]
  );

  /** The example's port only fits the example, so replacing it hands the image the port a blank start would have exposed. */
  function changeImage(nextImage: string) {
    isAwaitingFirstEdit.current = false;
    if (isExampleImage && nextImage !== HELLO_WORLD_IMAGE) {
      restoreDefaultPortOfExampleMapping();
    }
    image.field.onChange(nextImage);
  }

  function leaveImageField() {
    if (!isAwaitingFirstEdit.current) image.field.onBlur();
  }

  /** Takes the ports with the image, because the example only answers on its own port. */
  function fillInExampleImage() {
    const example = exampleImageServiceOverrides();
    setValue(`services.${serviceIndex}.expose`, example.expose, FILLED_IN_FIELD_OPTIONS);
    setValue(imageFieldName, example.image, FILLED_IN_FIELD_OPTIONS);
    analyticsService.track("configure_example_image_used", { category: "deployments" });
    setFocus(imageFieldName);
  }

  function restoreDefaultPortOfExampleMapping() {
    getValues(`services.${serviceIndex}.expose`).forEach((expose, exposeIndex) => {
      if (isExamplePortMapping(expose)) {
        setValue(`services.${serviceIndex}.expose.${exposeIndex}.port`, DEFAULT_HTTP_PORT);
      }
    });
  }

  /**
   * Seeds blank default credentials when enabling a private registry and clears
   * them when disabling. Seeding does not validate (`shouldValidate: !checked`)
   * so the empty password/host don't surface "required" errors before the user
   * types anything; clearing revalidates to drop any errors left behind.
   */
  const toggleCredentials = useCallback(
    (checked: boolean) => {
      onToggleCredentials(checked);
      setValue(`services.${serviceIndex}.credentials`, checked ? { ...defaultCredentials } : undefined, { shouldValidate: !checked, shouldDirty: true });
    },
    [onToggleCredentials, setValue, serviceIndex]
  );

  return (
    <Field className="gap-2">
      <FieldLabel htmlFor={`image-${serviceIndex}`}>
        Docker image <span className="text-destructive">*</span>
      </FieldLabel>
      <FieldContent>
        <Input
          ref={attachImageInput}
          id={`image-${serviceIndex}`}
          aria-label="Docker image"
          aria-required
          placeholder="e.g. ghcr.io/your-org/app:latest"
          value={image.field.value ?? ""}
          onChange={event => changeImage(normalizeDockerImage(event.target.value || ""))}
          onBlur={leaveImageField}
          error={!!image.fieldState.error}
          aria-describedby={deploysExampleAsIs ? exampleImageHintId : undefined}
          inputClassName={image.fieldState.error ? "h-9 focus-visible:ring-destructive" : "h-9"}
        />
        {!image.field.value && (
          <FieldDescription className="text-xs">
            No image yet?{" "}
            <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={fillInExampleImage}>
              Use the example image
            </Button>
          </FieldDescription>
        )}
        {deploysExampleAsIs && (
          <FieldDescription id={exampleImageHintId} className="text-xs">
            You can deploy this example as is or replace it with your own image.
          </FieldDescription>
        )}
        <FieldError className="text-muted-foreground">{image.fieldState.error?.message}</FieldError>
      </FieldContent>
      <div className="flex items-center gap-2">
        <Checkbox id={`private-registry-${serviceIndex}`} checked={hasCredentials} onCheckedChange={checked => toggleCredentials(!!checked)} />
        <Label htmlFor={`private-registry-${serviceIndex}`}>Private registry</Label>
      </div>
    </Field>
  );
};

function isExamplePortMapping(expose: ExposeType): boolean {
  return expose.port === HELLO_WORLD_PORT && expose.as === DEFAULT_HTTP_PORT;
}

/**
 * A kept credential shows as an empty box, so clearing it has to restore the reference rather than submit a blank one,
 * and the reference is read from the form's defaults because an import resets those and must not leave the old one behind.
 */
function keptCredentialOf(defaultValue: string | undefined): string {
  const reference = defaultValue ?? "";
  return isSdlReference(reference) ? reference : "";
}

const CredentialsFields: FC<{ serviceIndex: number }> = ({ serviceIndex }) => {
  const { control } = useFormContext<SdlBuilderFormValuesType>();
  const { defaultValues } = useFormState({ control });
  /** Matched by id, not position: removing a service shifts every later index while the seeded values keep their own order. */
  const serviceId = useWatch({ control, name: `services.${serviceIndex}.id` });
  const basePath = `services.${serviceIndex}.credentials` as const;

  const host = useController({ control, name: `${basePath}.host` });
  const username = useController({ control, name: `${basePath}.username` });
  const password = useController({ control, name: `${basePath}.password` });

  const [showPassword, setShowPassword] = useState(false);
  const isCustomHost = host.field.value === CUSTOM_HOST_ID || supportedHosts.every(option => option.id !== host.field.value);
  const seededCredentials = defaultValues?.services?.find(seeded => seeded?.id === serviceId)?.credentials;
  const keptUsername = keptCredentialOf(seededCredentials?.username);
  const keptPassword = keptCredentialOf(seededCredentials?.password);
  const isUsernameKept = isSdlReference(username.field.value ?? "");
  const isPasswordKept = isSdlReference(password.field.value ?? "");

  /**
   * `CUSTOM_HOST_ID` is a UI-only sentinel for the "Custom Registry" option; it
   * must never reach the form/SDL. Picking it stores an empty host (invalid
   * until the user types a real URL) rather than the placeholder string.
   */
  const selectHost = (value: string) => host.field.onChange(value === CUSTOM_HOST_ID ? "" : value);

  return (
    <div role="group" aria-label="Private registry credentials" className="flex flex-col gap-3 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
      <Field className="gap-2">
        <FieldLabel>
          Host <span className="text-destructive">*</span>
        </FieldLabel>
        <FieldContent>
          <Select value={isCustomHost ? CUSTOM_HOST_ID : host.field.value} onValueChange={selectHost}>
            <SelectTrigger aria-label="Registry host" className={`h-9 ${SELECT_TRUNCATE_VALUE}`}>
              <SelectValue placeholder="Select" />
            </SelectTrigger>
            <SelectContent>
              {supportedHosts.map(option => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                  {option.id !== CUSTOM_HOST_ID && ` - ${option.id}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {isCustomHost && (
            <Input
              aria-label="Custom registry URL"
              aria-required
              placeholder="e.g. myregistry.example.com"
              value={host.field.value === CUSTOM_HOST_ID ? "" : host.field.value ?? ""}
              onChange={host.field.onChange}
              onBlur={host.field.onBlur}
              error={!!host.fieldState.error}
              inputClassName="h-9"
            />
          )}
          <FieldError className="text-muted-foreground">{host.fieldState.error?.message}</FieldError>
        </FieldContent>
      </Field>

      <Field className="gap-2">
        <FieldLabel htmlFor={`credentials-username-${serviceIndex}`}>
          Username <span className="text-destructive">*</span>
        </FieldLabel>
        <FieldContent>
          <Input
            id={`credentials-username-${serviceIndex}`}
            aria-label="Registry username"
            aria-required
            value={isUsernameKept ? "" : username.field.value ?? ""}
            placeholder={isUsernameKept ? KEPT_CREDENTIAL_PLACEHOLDER : undefined}
            onChange={event => username.field.onChange(event.target.value || keptUsername)}
            onBlur={username.field.onBlur}
            error={!!username.fieldState.error}
            inputClassName="h-9"
          />
          <FieldError className="text-muted-foreground">{username.fieldState.error?.message}</FieldError>
        </FieldContent>
      </Field>

      <Field className="gap-2">
        <FieldLabel htmlFor={`credentials-password-${serviceIndex}`}>
          Password <span className="text-destructive">*</span>
        </FieldLabel>
        <FieldContent>
          <Input
            id={`credentials-password-${serviceIndex}`}
            aria-label="Registry password"
            aria-required
            type={showPassword ? "text" : "password"}
            value={isPasswordKept ? "" : password.field.value ?? ""}
            placeholder={isPasswordKept ? KEPT_CREDENTIAL_PLACEHOLDER : undefined}
            onChange={event => password.field.onChange(event.target.value || keptPassword)}
            onBlur={password.field.onBlur}
            error={!!password.fieldState.error}
            inputClassName="h-9"
            endIcon={
              <button
                type="button"
                className="flex h-full items-center pr-2 text-muted-foreground hover:text-foreground"
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(value => !value)}
              >
                {showPassword ? <EyeIcon /> : <EyeClosedIcon />}
              </button>
            }
          />
          <FieldError className="text-muted-foreground">{password.fieldState.error?.message}</FieldError>
        </FieldContent>
      </Field>
    </div>
  );
};

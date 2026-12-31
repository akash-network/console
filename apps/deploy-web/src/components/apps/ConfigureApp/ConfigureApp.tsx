"use client";
import { type FormEvent, useId, useState } from "react";
import {
  Button,
  GithubLogo,
  Input,
  Label,
  LoadingButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea
} from "@akashnetwork/ui/components";
import { Lock } from "lucide-react";

import type { RepositoryPreview } from "../appBuild/appBuild";
import { COMPUTE_SIZES, DEFAULT_PORT, isValidPort, parseVariables } from "../appSettings/appSettings";
import { ReadinessFindings } from "../ReadinessFindings/ReadinessFindings";

export type AppConfiguration = {
  name: string;
  branch: string;
  rootDirectory: string;
  port: number;
  cpu: number;
  memory: string;
  storage: string;
  env: Record<string, string>;
};

type Props = {
  preview: RepositoryPreview;
  detectedRootDirectory: string;
  isDetecting: boolean;
  detectionError?: string;
  isDeploying: boolean;
  error?: string;
  onRootDirectoryChange: (rootDirectory: string) => void;
  onDeploy: (configuration: AppConfiguration) => void;
  onBack: () => void;
};

/** Everything here has a working default, so a repository Console recognised deploys with one click. */
export function ConfigureApp({
  preview,
  detectedRootDirectory,
  isDetecting,
  detectionError,
  isDeploying,
  error,
  onRootDirectoryChange,
  onDeploy,
  onBack
}: Props) {
  const [name, setName] = useState(preview.suggestedName);
  const [branch, setBranch] = useState(preview.defaultBranch);
  const [rootDirectory, setRootDirectory] = useState(detectedRootDirectory);
  const rootDirectoryHintId = useId();
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [sizeId, setSizeId] = useState(COMPUTE_SIZES[0].id);
  const [variables, setVariables] = useState("");
  const { env, unreadableLines } = parseVariables(variables);
  const hasValidPort = isValidPort(Number(port));
  const canDeploy = name.trim().length > 0 && hasValidPort && unreadableLines.length === 0;

  const deploy = (event: FormEvent) => {
    event.preventDefault();
    if (!canDeploy) return;

    const { cpu, memory, storage } = COMPUTE_SIZES.find(size => size.id === sizeId) ?? COMPUTE_SIZES[0];
    onDeploy({ name: name.trim(), branch, rootDirectory: rootDirectory.trim(), port: Number(port), cpu, memory, storage, env });
  };

  const detectRootDirectory = () => {
    if (rootDirectory.trim() !== detectedRootDirectory || detectionError || isDetecting) onRootDirectoryChange(rootDirectory.trim());
  };

  return (
    <form onSubmit={deploy} className="mx-auto flex max-w-2xl flex-col gap-6 rounded-xl border bg-card p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
        <GithubLogo className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="font-medium">{preview.repository}</span>
        {preview.isPrivate && <Lock className="h-3.5 w-3.5 text-muted-foreground" aria-label="Private" />}
        <span className="ml-auto text-muted-foreground">
          Detected: <span className="font-medium text-foreground">{isDetecting ? "Detecting…" : preview.preset.label}</span>
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <Input
          label="Root directory"
          placeholder="./"
          value={rootDirectory}
          maxLength={256}
          onChange={event => setRootDirectory(event.target.value)}
          onBlur={detectRootDirectory}
          error={!!detectionError}
          aria-invalid={!!detectionError}
          aria-describedby={rootDirectoryHintId}
        />
        {detectionError ? (
          <p id={rootDirectoryHintId} role="alert" className="text-[13px] text-destructive">
            {detectionError}
          </p>
        ) : (
          <p id={rootDirectoryHintId} className="text-[13px] text-muted-foreground">
            The folder your app lives in, such as apps/web in a monorepo. Leave empty for the repository root.
          </p>
        )}
      </div>

      <div className="grid items-end gap-4 sm:grid-cols-2">
        <Input label="App name" value={name} maxLength={100} onChange={event => setName(event.target.value)} />
        <div className="space-y-1">
          <Label htmlFor="production-branch">Production branch</Label>
          <Select value={branch} onValueChange={setBranch}>
            <SelectTrigger id="production-branch">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {preview.branches.map(name => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="compute-size">Size</Label>
          <Select value={sizeId} onValueChange={setSizeId}>
            <SelectTrigger id="compute-size">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {COMPUTE_SIZES.map(size => (
                <SelectItem key={size.id} value={size.id}>
                  {size.label} ({size.summary})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Input label="Port" inputMode="numeric" value={port} onChange={event => setPort(event.target.value)} error={!hasValidPort} />
      </div>
      {hasValidPort ? (
        <p className="-mt-3 text-[13px] text-muted-foreground">
          Console passes the port to your app as <code>PORT</code> and publishes it over HTTP.
        </p>
      ) : (
        <p role="alert" className="-mt-3 text-[13px] text-destructive">
          Enter a port between 1 and 65535.
        </p>
      )}

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="variables">Environment variables</Label>
        <Textarea
          id="variables"
          rows={4}
          placeholder={"API_URL=https://api.example.com\nLOG_LEVEL=info"}
          value={variables}
          onChange={event => setVariables(event.target.value)}
          className="font-mono text-[13px]"
        />
        {unreadableLines.length > 0 ? (
          <p role="alert" className="text-[13px] text-destructive">
            Write each variable as NAME=value. Couldn&apos;t read: {unreadableLines[0]}
          </p>
        ) : (
          <p className="text-[13px] text-muted-foreground">One NAME=value per line. They&apos;re available during the build and at runtime.</p>
        )}
      </div>

      {!isDetecting && !detectionError && rootDirectory.trim() === detectedRootDirectory && (
        <ReadinessFindings findings={preview.readiness} checkedBranch={branch === preview.defaultBranch ? undefined : preview.defaultBranch} />
      )}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="ghost" onClick={onBack} disabled={isDeploying}>
          Back
        </Button>
        <LoadingButton type="submit" loading={isDeploying} disabled={!canDeploy}>
          Deploy
        </LoadingButton>
      </div>
    </form>
  );
}

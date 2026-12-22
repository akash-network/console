"use client";
import type { SceneCamera } from "./SceneKit";
import { SceneCanvas, SceneCursor, useSceneAnchors } from "./SceneKit";
import { EASE, keyframes, pressAmount, tween, typedText, veilOpacity } from "./sceneMath";
import { ACME, ACME_PROJECTS } from "./sceneSamples";
import type { DeploymentStatus, UpdateCardState } from "./SidekickSceneKit";
import {
  SidekickAnswer,
  SidekickDeploymentPage,
  SidekickDiagnosis,
  SidekickExamplePrompts,
  SidekickPanel,
  SidekickProjectsPage,
  SidekickQuestion,
  SidekickReads,
  SidekickTemplateCard,
  SidekickUpdateCard,
  SidekickWindow,
  WINDOW_SCALE
} from "./SidekickSceneKit";

export const SIDEKICK_SCENE_SECONDS = 9;

const DIAGNOSE_QUESTION = 'This deployment shows "Deploy failed" (web exited with code 1). What went wrong, and how do I fix it?';
const SUGGESTED_FIX = "Set DATABASE_URL on web to point at your db service, and it should start. I can update the deployment for you.";
const TEMPLATE_ANSWER = "Hello World is a good first deploy: Console's own starter web page, and providers have room for it now.";

type SceneProps = { time: number };

export type AnchorAt = ReturnType<typeof useSceneAnchors>["anchorAt"];

/** Anchors are laid out in window pixels, while the camera and cursor work on the scaled-down canvas. */
export function canvasAnchorAt(anchorAt: AnchorAt, name: string, fallbackX: number, fallbackY: number): [number, number] {
  const [x, y] = anchorAt(name, fallbackX, fallbackY);
  return [x * WINDOW_SCALE, y * WINDOW_SCALE];
}

const TEMPLATE_CARD_AT = 5.4;

export function SidekickAskScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors(time >= TEMPLATE_CARD_AT);
  const launcher = canvasAnchorAt(anchorAt, "sidekick-launcher", 925, 28);
  const firstPrompt = canvasAnchorAt(anchorAt, "sidekick-prompt-0", 930, 330);
  const deploy = canvasAnchorAt(anchorAt, "sidekick-deploy", 1040, 560);
  const dock = tween(time, 1.7, 2.25, EASE.ui);
  const hasAsked = time >= 3.25;
  const camera = keyframes<SceneCamera>(time, [
    [0, 400, 225, 1],
    [0.5, 400, 225, 1],
    [1.3, 600, 130, 1.3],
    [1.85, 600, 130, 1.3],
    [2.6, 640, 250, 1.28],
    [8.2, 640, 250, 1.28],
    [8.9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 430, 330],
    [0.5, 430, 330],
    [1.35, ...launcher],
    [1.75, ...launcher],
    [2.7, ...firstPrompt],
    [3.3, ...firstPrompt],
    [4.0, 690, 420],
    [6.0, 690, 420],
    [6.7, ...deploy],
    [8.2, ...deploy],
    [8.9, 430, 330]
  ]);
  const reads = [
    { label: "Reading templates", appear: tween(time, 3.55, 3.75, EASE.back) },
    { label: "Check availability", appear: tween(time, 3.9, 4.1, EASE.back) }
  ];
  const answer = typedText(TEMPLATE_ANSWER, time, 4.35, 5.3);

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, SIDEKICK_SCENE_SECONDS)}>
      <SidekickWindow>
        <SidekickProjectsPage
          organization={ACME}
          projects={ACME_PROJECTS}
          dock={dock}
          launcherHighlight={tween(time, 1.25, 1.45) * (1 - tween(time, 2.2, 2.5))}
          launcherPress={pressAmount(time, 1.7)}
        />
        <SidekickPanel openness={dock} hasNewChat={hasAsked} isScrolledToEnd={time >= TEMPLATE_CARD_AT}>
          {hasAsked ? (
            <>
              <SidekickQuestion appear={tween(time, 3.25, 3.45, EASE.ui)}>Deploy a web app</SidekickQuestion>
              <SidekickReads reads={reads} />
              {answer && <SidekickAnswer>{answer}</SidekickAnswer>}
              <SidekickTemplateCard appear={tween(time, TEMPLATE_CARD_AT, 5.75, EASE.ui)} deployHighlight={time > 6.65 ? 1 : 0} />
            </>
          ) : (
            <SidekickExamplePrompts hoveredIndex={time > 2.65 ? 0 : -1} press={pressAmount(time, 3.25)} />
          )}
        </SidekickPanel>
      </SidekickWindow>
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[1.7, 3.25]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

export function SidekickDiagnoseScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors();
  const diagnose = canvasAnchorAt(anchorAt, "sidekick-diagnose", 120, 318);
  const dock = tween(time, 1.75, 2.3, EASE.ui);
  const camera = keyframes<SceneCamera>(time, [
    [0, 400, 225, 1],
    [0.5, 400, 225, 1],
    [1.3, 200, 180, 1.35],
    [1.9, 200, 180, 1.35],
    [2.7, 600, 250, 1.22],
    [8.2, 600, 250, 1.22],
    [8.9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 420, 360],
    [0.5, 420, 360],
    [1.35, ...diagnose],
    [1.85, ...diagnose],
    [2.7, 380, 400],
    [8.9, 420, 360]
  ]);
  const reads = [
    { label: "Reading deployment", appear: tween(time, 2.65, 2.85, EASE.back) },
    { label: "Read logs (web, last 200 lines)", appear: tween(time, 3.0, 3.2, EASE.back) },
    { label: "Read events (web, last 200 lines)", appear: tween(time, 3.35, 3.55, EASE.back) }
  ];
  const diagnosis = tween(time, 3.85, 4.2, EASE.ui);
  const answer = typedText(SUGGESTED_FIX, time, 4.45, 5.6);

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, SIDEKICK_SCENE_SECONDS)}>
      <SidekickWindow>
        <SidekickDeploymentPage
          organization={ACME}
          status="failed"
          dock={dock}
          diagnoseHighlight={tween(time, 1.25, 1.35) * (1 - tween(time, 1.9, 2.0))}
          diagnosePress={pressAmount(time, 1.75)}
        />
        <SidekickPanel openness={dock} contextLabel="storefront-web" hasNewChat isScrolledToEnd={time > 4.6}>
          <SidekickQuestion appear={tween(time, 2.15, 2.35, EASE.ui)}>{DIAGNOSE_QUESTION}</SidekickQuestion>
          <SidekickReads reads={reads} />
          {diagnosis > 0 && <SidekickDiagnosis appear={diagnosis} />}
          {answer && <SidekickAnswer>{answer}</SidekickAnswer>}
        </SidekickPanel>
      </SidekickWindow>
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[1.75]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

const APPLY_AT = 1.9;
const SENT_AT = 2.7;
const RUNNING_AT = 4.5;

function updateCardStateAt(time: number): UpdateCardState {
  if (time < APPLY_AT) return "asking";
  return time < SENT_AT ? "applying" : "sent";
}

function deploymentStatusAt(time: number): DeploymentStatus {
  if (time < SENT_AT) return "failed";
  return time < RUNNING_AT ? "updating" : "running";
}

export function SidekickConfirmScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors();
  const apply = canvasAnchorAt(anchorAt, "sidekick-apply", 1010, 560);
  const camera = keyframes<SceneCamera>(time, [
    [0, 640, 300, 1.32],
    [2.2, 640, 300, 1.32],
    [3.1, 400, 225, 1],
    [9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 600, 420],
    [0.45, 600, 420],
    [1.4, ...apply],
    [2.0, ...apply],
    [2.9, 330, 330],
    [9, 330, 330]
  ]);

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, SIDEKICK_SCENE_SECONDS)}>
      <SidekickWindow>
        <SidekickDeploymentPage organization={ACME} status={deploymentStatusAt(time)} dock={1} visitAppear={tween(time, RUNNING_AT, 4.9, EASE.ui)} />
        <SidekickPanel openness={1} contextLabel="storefront-web" hasNewChat isScrolledToEnd>
          <SidekickDiagnosis />
          <SidekickAnswer>{SUGGESTED_FIX}</SidekickAnswer>
          <SidekickUpdateCard
            state={updateCardStateAt(time)}
            applyHighlight={time > 1.3 && time < 2.0 ? 1 : 0}
            applyPress={pressAmount(time, APPLY_AT)}
            spinnerTurn={time}
          />
        </SidekickPanel>
      </SidekickWindow>
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[APPLY_AT]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

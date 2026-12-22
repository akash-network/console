"use client";
import { Boxes, ChartLine, Gamepad2, KeyRound, MessageSquareText, PenLine, Sparkles, Workflow } from "lucide-react";

import type { SceneCamera } from "./SceneKit";
import { SceneButton, SceneCanvas, SceneCursor, SceneField, SceneInfoNote, SceneModal, SceneModalLayer, SceneToast, useSceneAnchors } from "./SceneKit";
import { caretOpacity, EASE, keyframes, mix, pressAmount, tween, typedText, veilOpacity } from "./sceneMath";
import { ACME, HARBORLINE, NORTHWIND } from "./sceneSamples";
import { SidekickWindow, WINDOW_SCALE } from "./SidekickSceneKit";
import { canvasAnchorAt } from "./sidekickScenes";
import type { PublishCheck, SceneTemplate } from "./TemplateSharingSceneKit";
import {
  ConfigureTemplatePage,
  galleryCardSlot,
  SceneGalleryCard,
  ScenePublishChecks,
  SceneShareOptions,
  TemplateDetailPage,
  TemplateGalleryPage
} from "./TemplateSharingSceneKit";

export const TEMPLATE_SHARING_SCENE_SECONDS = 9;

type SceneProps = { time: number };

const AKASH = { id: "akash", name: "Akash Network", hue: 0, isVerified: true };
const LAMBDA_GARAGE = { id: "lambda", name: "Lambda Garage", hue: 32, isVerified: true };
const BLOCKFORGE = { id: "blockforge", name: "Blockforge", hue: 120 };

const TEMPLATE = {
  llama: {
    title: "Llama 3.1 chat",
    summary: "Chat with an open model on your own GPU.",
    icon: MessageSquareText,
    publisher: AKASH,
    isOfficial: true,
    resources: { gpu: "RTX 4090", cpu: "8", memory: "32 GiB", storage: "100 GiB" },
    deploys: 412
  },
  postgres: {
    title: "PostgreSQL",
    summary: "A Postgres database with persistent storage.",
    icon: Boxes,
    publisher: AKASH,
    isOfficial: true,
    resources: { cpu: "1", memory: "1 GiB", storage: "10 GiB" },
    deploys: 268
  },
  helloWorld: {
    title: "Hello World",
    summary: "Console's starter web page.",
    icon: Sparkles,
    publisher: AKASH,
    isOfficial: true,
    resources: { cpu: "0.5", memory: "512 MiB", storage: "1 GiB" },
    deploys: 980
  },
  comfy: {
    title: "ComfyUI studio",
    summary: "Node-based image generation on a GPU.",
    icon: Sparkles,
    publisher: LAMBDA_GARAGE,
    stillUp: "88% still up after 24 h",
    resources: { gpu: "RTX 4090", cpu: "8", memory: "32 GiB", storage: "60 GiB" },
    deploys: 41,
    forks: 6
  },
  minecraft: {
    title: "Minecraft server",
    summary: "Paper server with a persistent world.",
    icon: Gamepad2,
    publisher: BLOCKFORGE,
    stillUp: "94% still up after 24 h",
    resources: { cpu: "2", memory: "4 GiB", storage: "10 GiB" },
    deploys: 28,
    forks: 3
  },
  n8n: {
    title: "n8n",
    summary: "Workflow automation with its own queue.",
    icon: Workflow,
    publisher: NORTHWIND,
    isTrending: true,
    stillUp: "91% still up after 24 h",
    resources: { cpu: "1", memory: "2 GiB", storage: "5 GiB" },
    deploys: 19,
    forks: 4
  },
  ghost: {
    title: "Ghost blog",
    summary: "Ghost with MySQL, ready for a domain.",
    icon: PenLine,
    publisher: HARBORLINE,
    stillUp: "97% still up after 24 h",
    resources: { cpu: "1", memory: "1 GiB", storage: "5 GiB" },
    deploys: 15,
    forks: 1
  },
  vaultwarden: {
    title: "Vaultwarden",
    summary: "Self-hosted password manager.",
    icon: KeyRound,
    publisher: LAMBDA_GARAGE,
    stillUp: "99% still up after 24 h",
    resources: { cpu: "0.5", memory: "512 MiB", storage: "2 GiB" },
    deploys: 12
  },
  plausible: {
    title: "Plausible",
    summary: "Privacy-friendly web analytics.",
    icon: ChartLine,
    publisher: NORTHWIND,
    isTrending: true,
    stillUp: "90% still up after 24 h",
    resources: { cpu: "1", memory: "2 GiB", storage: "10 GiB" },
    deploys: 9,
    forks: 2
  }
} satisfies Record<string, SceneTemplate>;

const ALL_POPULAR: SceneTemplate[] = [TEMPLATE.llama, TEMPLATE.comfy, TEMPLATE.postgres, TEMPLATE.minecraft, TEMPLATE.helloWorld, TEMPLATE.n8n];
const COMMUNITY_POPULAR: SceneTemplate[] = [TEMPLATE.comfy, TEMPLATE.minecraft, TEMPLATE.n8n, TEMPLATE.ghost, TEMPLATE.vaultwarden, TEMPLATE.plausible];
const COMMUNITY_TRENDING: SceneTemplate[] = [TEMPLATE.n8n, TEMPLATE.comfy, TEMPLATE.plausible, TEMPLATE.minecraft, TEMPLATE.vaultwarden, TEMPLATE.ghost];

const COMMUNITY_CLICK_AT = 1.75;
const TRENDING_CLICK_AT = 3.6;

export function TemplateGalleryScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors();
  const community = canvasAnchorAt(anchorAt, "gallery-source-community", 450, 153);
  const trending = canvasAnchorAt(anchorAt, "gallery-sort-trending", 930, 153);
  const firstCard = galleryCardSlot(0);
  const hoveredCard: [number, number] = [(firstCard.x + 150) * WINDOW_SCALE, (firstCard.y + 70) * WINDOW_SCALE];
  const camera = keyframes<SceneCamera>(time, [
    [0, 400, 225, 1],
    [0.5, 400, 225, 1],
    [1.3, 330, 140, 1.55],
    [2.3, 330, 140, 1.55],
    [3.0, 520, 150, 1.45],
    [4.4, 520, 150, 1.45],
    [5.2, 290, 230, 1.45],
    [8.2, 290, 230, 1.45],
    [8.9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 520, 360],
    [0.5, 520, 360],
    [1.4, ...community],
    [1.95, ...community],
    [3.15, ...trending],
    [3.75, ...trending],
    [4.7, ...hoveredCard],
    [8.2, ...hoveredCard],
    [8.9, 520, 360]
  ]);
  const isCommunity = time >= COMMUNITY_CLICK_AT;
  const isTrending = time >= TRENDING_CLICK_AT;
  const allCardsFade = 1 - tween(time, COMMUNITY_CLICK_AT, COMMUNITY_CLICK_AT + 0.2);
  const reorder = tween(time, TRENDING_CLICK_AT + 0.05, TRENDING_CLICK_AT + 0.7, EASE.ui);
  const hover = tween(time, 4.6, 4.8) * (1 - tween(time, 8.1, 8.3));

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, TEMPLATE_SHARING_SCENE_SECONDS)}>
      <SidekickWindow>
        <TemplateGalleryPage
          organization={ACME}
          source={isCommunity ? "community" : "all"}
          sort={isTrending ? "trending" : "popular"}
          hoveredSource={time > 1.35 && time < 2.0 ? "community" : undefined}
          hoveredSort={time > 3.1 && time < 3.8 ? "trending" : undefined}
          press={Math.max(pressAmount(time, COMMUNITY_CLICK_AT), pressAmount(time, TRENDING_CLICK_AT))}
        >
          {allCardsFade > 0 &&
            ALL_POPULAR.map((template, index) => (
              <SceneGalleryCard key={`all-${template.title}`} template={template} {...galleryCardSlot(index)} appear={allCardsFade} />
            ))}
          {isCommunity &&
            COMMUNITY_POPULAR.map((template, index) => {
              const from = galleryCardSlot(index);
              const to = galleryCardSlot(COMMUNITY_TRENDING.indexOf(template));
              const appear = tween(time, COMMUNITY_CLICK_AT + 0.15 + 0.05 * index, COMMUNITY_CLICK_AT + 0.55 + 0.05 * index, EASE.ui);
              return (
                <SceneGalleryCard
                  key={template.title}
                  template={template}
                  x={mix(from.x, to.x, reorder)}
                  y={mix(from.y, to.y, reorder)}
                  width={from.width}
                  appear={appear}
                  hover={template === COMMUNITY_TRENDING[0] ? hover : 0}
                />
              );
            })}
        </TemplateGalleryPage>
      </SidekickWindow>
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[COMMUNITY_CLICK_AT, TRENDING_CLICK_AT]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

const STOREFRONT_SUMMARY = "Next.js shop with its API and Postgres.";
const OPEN_SAVE_AT = 1.6;
const CONFIRM_SAVE_AT = 5.35;

export function TemplateSaveScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors();
  const save = canvasAnchorAt(anchorAt, "save-template", 1010, 100);
  const summaryField = anchorAt("template-summary", 400, 250, 60);
  const confirm = anchorAt("confirm-save", 560, 380);
  const camera = keyframes<SceneCamera>(time, [
    [0, 400, 225, 1],
    [0.4, 400, 225, 1],
    [1.2, 533, 150, 1.5],
    [1.9, 533, 150, 1.5],
    [2.5, 400, 225, 1.05],
    [5.6, 400, 225, 1.05],
    [6.4, 280, 140, 1.45],
    [8.2, 280, 140, 1.45],
    [8.9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 500, 340],
    [0.4, 500, 340],
    [1.25, ...save],
    [1.75, ...save],
    [2.5, 600, 330],
    [2.9, ...summaryField],
    [3.2, ...summaryField],
    [4.6, 620, 330],
    [5.0, ...confirm],
    [5.5, ...confirm],
    [6.4, 430, 330],
    [8.9, 500, 340]
  ]);
  const modalOpenness =
    tween(time, OPEN_SAVE_AT + 0.02, OPEN_SAVE_AT + 0.3, EASE.ui) * (1 - tween(time, CONFIRM_SAVE_AT + 0.05, CONFIRM_SAVE_AT + 0.3, EASE.out));
  const summary = typedText(STOREFRONT_SUMMARY, time, 3.3, 4.5);
  const isTyping = time > 3.3 && time < 4.5;
  const caret = isTyping ? 1 : caretOpacity(time);
  const isSummaryFocused = time >= 3.1;
  const templatePage = tween(time, CONFIRM_SAVE_AT + 0.2, CONFIRM_SAVE_AT + 0.65, EASE.out);

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, TEMPLATE_SHARING_SCENE_SECONDS)}>
      <SidekickWindow>
        <div style={{ position: "absolute", inset: 0, opacity: 1 - templatePage }}>
          <ConfigureTemplatePage
            organization={ACME}
            saveHighlight={tween(time, 1.2, 1.35) * (1 - tween(time, 1.9, 2.05))}
            savePress={pressAmount(time, OPEN_SAVE_AT)}
          />
        </div>
        {templatePage > 0 && (
          <div style={{ position: "absolute", inset: 0, opacity: templatePage, transform: `translateY(${6 * (1 - templatePage)}px)` }}>
            <TemplateDetailPage organization={ACME} title="storefront" summary={STOREFRONT_SUMMARY} visibility="private" />
          </div>
        )}
      </SidekickWindow>
      <SceneModalLayer openness={modalOpenness}>
        <SceneModal
          openness={modalOpenness}
          width={440}
          title="Save template"
          description="Only the title is needed. You can change everything later on the template page."
          footer={
            <>
              <SceneButton kind="ghost">Cancel</SceneButton>
              <SceneButton kind="primary" anchor="confirm-save" hover={tween(time, 5.0, 5.1)} press={pressAmount(time, CONFIRM_SAVE_AT)}>
                Save template
              </SceneButton>
            </>
          }
        >
          <SceneField label="Title" value="storefront" placeholder="" hint="From the deployment name" isFocused={!isSummaryFocused} caret={caret} />
          <SceneField
            anchor="template-summary"
            label="Summary"
            isOptional
            value={summary}
            placeholder="What does it run?"
            isFocused={isSummaryFocused}
            caret={caret}
            rows={2}
          />
          <SceneInfoNote>Saved as Private in storefront. Share it from the template page.</SceneInfoNote>
        </SceneModal>
      </SceneModalLayer>
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[OPEN_SAVE_AT, 3.1, CONFIRM_SAVE_AT]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

const OPEN_SHARE_AT = 1.5;
const PICK_PUBLIC_AT = 2.95;
const MAKE_PUBLIC_AT = 5.85;
const CHECK_LABELS = ["SDL is valid", "No secrets in values", "Images allowed", "Images use a fixed tag"];

function publishChecksAt(time: number): PublishCheck[] {
  return CHECK_LABELS.map((label, index) => {
    const passAt = PICK_PUBLIC_AT + 0.65 + 0.35 * index;
    return { label, appear: tween(time, passAt - 0.3, passAt), isPassed: time >= passAt };
  });
}

export function TemplateShareScene({ time }: SceneProps) {
  const { anchorAt, rootRef } = useSceneAnchors(time >= PICK_PUBLIC_AT + 0.4);
  const share = canvasAnchorAt(anchorAt, "template-share", 830, 125);
  const publicOption = anchorAt("share-public", 560, 150);
  const makePublic = anchorAt("make-public", 560, 400);
  const camera = keyframes<SceneCamera>(time, [
    [0, 400, 225, 1],
    [0.4, 400, 225, 1],
    [1.1, 533, 150, 1.5],
    [1.7, 533, 150, 1.5],
    [2.3, 400, 225, 1],
    [9, 400, 225, 1]
  ]);
  const [cursorX, cursorY] = keyframes<[number, number]>(time, [
    [0, 520, 350],
    [0.4, 520, 350],
    [1.15, ...share],
    [1.65, ...share],
    [2.4, 520, 330],
    [2.75, ...publicOption],
    [3.1, ...publicOption],
    [4.0, 640, 300],
    [5.2, ...makePublic],
    [6.0, ...makePublic],
    [6.7, 470, 360],
    [9, 470, 360]
  ]);
  const modalOpenness =
    tween(time, OPEN_SHARE_AT + 0.02, OPEN_SHARE_AT + 0.3, EASE.ui) * (1 - tween(time, MAKE_PUBLIC_AT + 0.05, MAKE_PUBLIC_AT + 0.3, EASE.out));
  const isPublicPicked = time >= PICK_PUBLIC_AT;
  const checks = publishChecksAt(time);
  const haveChecksPassed = checks.every(check => check.isPassed);
  const isPublic = time >= MAKE_PUBLIC_AT + 0.25;
  const toastOpenness = tween(time, MAKE_PUBLIC_AT + 0.35, MAKE_PUBLIC_AT + 0.65, EASE.ui) * (1 - tween(time, 8.3, 8.55));

  return (
    <SceneCanvas ref={rootRef} camera={camera} veil={veilOpacity(time, TEMPLATE_SHARING_SCENE_SECONDS)}>
      <SidekickWindow>
        <TemplateDetailPage
          organization={ACME}
          title="storefront"
          summary={STOREFRONT_SUMMARY}
          visibility={isPublic ? "public" : "private"}
          visibilityPop={tween(time, MAKE_PUBLIC_AT + 0.25, MAKE_PUBLIC_AT + 0.45, EASE.out) * (1 - tween(time, MAKE_PUBLIC_AT + 0.45, MAKE_PUBLIC_AT + 0.75))}
          shareHighlight={tween(time, 1.1, 1.25) * (1 - tween(time, 1.6, 1.75))}
          sharePress={pressAmount(time, OPEN_SHARE_AT)}
        />
      </SidekickWindow>
      <SceneModalLayer openness={modalOpenness}>
        <SceneModal
          openness={modalOpenness}
          width={520}
          title="Share storefront"
          description="Choose who can find and deploy it."
          footer={
            <>
              <SceneButton kind="ghost">Cancel</SceneButton>
              <SceneButton
                kind="primary"
                anchor="make-public"
                isDisabled={!isPublicPicked || !haveChecksPassed}
                hover={haveChecksPassed ? tween(time, 5.2, 5.3) : 0}
                press={pressAmount(time, MAKE_PUBLIC_AT)}
              >
                Make public
              </SceneButton>
            </>
          }
        >
          <SceneShareOptions
            organization={ACME}
            current="private"
            selected={isPublicPicked ? "public" : "private"}
            hovered={time > 2.7 && time < 3.2 ? "public" : undefined}
            press={pressAmount(time, PICK_PUBLIC_AT)}
          />
          <ScenePublishChecks checks={checks} expand={tween(time, PICK_PUBLIC_AT + 0.05, PICK_PUBLIC_AT + 0.4, EASE.ui)} spinnerTurn={time * 1.4} />
        </SceneModal>
      </SceneModalLayer>
      <SceneToast openness={toastOpenness} title="The template is public" description="It's in the gallery now." />
      <SceneCursor x={cursorX} y={cursorY} time={time} clicks={[OPEN_SHARE_AT, PICK_PUBLIC_AT, MAKE_PUBLIC_AT]} zoom={camera[2]} />
    </SceneCanvas>
  );
}

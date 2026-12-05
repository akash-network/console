import { describe, expect, it } from "bun:test";

import type { SceneId } from "./scenes";
import { SCENES } from "./scenes";
import { WhatsNewScene } from "./WhatsNewScene";

import { render } from "@testing-library/react";

const SCENE_IDS = Object.keys(SCENES) as SceneId[];

describe(WhatsNewScene.name, () => {
  it("scales the 800x450 scene to fit the given box", () => {
    const { stage } = setup({ sceneId: "projects", time: 0, width: 400, height: 225 });

    expect(stage.style.transform).toBe("scale(0.5)");
    expect(stage.style.left).toBe("0px");
    expect(stage.style.top).toBe("0px");
  });

  it("centers the scene when the box is wider than 16:9", () => {
    const { stage } = setup({ sceneId: "projects", time: 0, width: 1000, height: 225 });

    expect(stage.style.transform).toBe("scale(0.5)");
    expect(stage.style.left).toBe("300px");
  });

  it("hides the decorative scene from assistive tech", () => {
    const { container } = setup({ sceneId: "projects", time: 0, width: 400, height: 225 });

    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it.each(SCENE_IDS)("draws the %s scene at every moment of its timeline", sceneId => {
    const { durationSeconds } = SCENES[sceneId];
    const { stage, rerender } = setup({ sceneId, time: 0, width: 800, height: 450 });

    for (let time = 0; time <= durationSeconds + 1; time += 0.25) {
      rerender(<WhatsNewScene sceneId={sceneId} time={time} width={800} height={450} />);

      expect(stage.textContent).not.toBe("");
    }
  });

  function setup(input: { sceneId: SceneId; time: number; width: number; height: number }) {
    const result = render(<WhatsNewScene {...input} />);
    const stage = result.container.firstElementChild?.firstElementChild as HTMLElement;
    return { ...result, stage };
  }
});

import { describe, expect, it } from "vitest";

import { UrlService } from "./urlUtils";

describe(UrlService.home.name, () => {
  it("returns the deployments list", () => {
    expect(UrlService.home()).toBe("/deployments");
  });
});

describe(UrlService.billing.name, () => {
  it("returns /billing with no params by default", () => {
    expect(UrlService.billing()).toBe("/billing");
  });

  it("returns /billing with openPayment query param when specified", () => {
    expect(UrlService.billing({ openPayment: true })).toBe("/billing?openPayment=true");
  });

  it("returns /billing without query param when openPayment is false", () => {
    expect(UrlService.billing({ openPayment: false })).toBe("/billing");
  });
});

describe(UrlService.projects.name, () => {
  it("returns the projects list", () => {
    expect(UrlService.projects()).toBe("/projects");
    expect(UrlService.projects({ intent: "tools" })).toBe("/projects?intent=tools");
  });
});

describe(UrlService.project.name, () => {
  it("returns the project page", () => {
    expect(UrlService.project("project-1")).toBe("/projects/project-1");
  });
});

describe(UrlService.onboardingPicker.name, () => {
  it("returns the onboarding page with no params by default", () => {
    expect(UrlService.onboardingPicker()).toBe("/onboarding");
  });

  it("carries the picked intent and the coupon deep link as query params", () => {
    expect(UrlService.onboardingPicker({ intent: "app" })).toBe("/onboarding?intent=app");
    expect(UrlService.onboardingPicker({ redeemCoupon: true })).toBe("/onboarding?redeemCoupon=true");
  });
});

describe(UrlService.newDeployment.name, () => {
  it("returns the picker by default", () => {
    expect(UrlService.newDeployment()).toBe("/new-deployment");
  });

  it("carries the project a deployment starts in", () => {
    expect(UrlService.newDeployment({ projectId: "project-1" })).toBe("/new-deployment?projectId=project-1");
  });

  it("carries the reservation a deployment runs on", () => {
    expect(UrlService.newDeployment({ reservation: "r1" })).toBe("/new-deployment?reservation=r1");
  });
});

describe(UrlService.configureDeployment.name, () => {
  it("builds the base configure path with strategy params", () => {
    expect(UrlService.configureDeployment({ templateId: "abc", sdlStrategy: "default", bidStrategy: "auto" })).toBe(
      "/new-deployment/configure?templateId=abc&sdl-strategy=default&bid-strategy=auto"
    );
  });

  it("puts dseq in the path once present", () => {
    expect(UrlService.configureDeployment({ dseq: "12345", bidStrategy: "auto" })).toBe("/new-deployment/configure/12345?bid-strategy=auto");
  });

  it("omits absent params", () => {
    expect(UrlService.configureDeployment({})).toBe("/new-deployment/configure");
  });

  it("includes the draft id when present", () => {
    expect(UrlService.configureDeployment({ draftId: "draft-1", bidStrategy: "select" })).toBe("/new-deployment/configure?bid-strategy=select&draftId=draft-1");
  });

  it("keeps the draft id alongside the dseq path segment", () => {
    expect(UrlService.configureDeployment({ dseq: "12345", draftId: "draft-1" })).toBe("/new-deployment/configure/12345?draftId=draft-1");
  });

  it("carries the reservation a deployment runs on", () => {
    expect(UrlService.configureDeployment({ vm: true, reservation: "r1" })).toBe("/new-deployment/configure?vm=true&reservation=r1");
  });

  it("builds a user template path", () => {
    expect(UrlService.configureDeployment({ userTemplateId: "user-1" })).toBe("/new-deployment/configure?userTemplateId=user-1");
  });

  it("carries a linked gpu setup and organization", () => {
    expect(
      UrlService.configureDeployment({
        gpuVendor: "nvidia",
        gpuModel: "h100",
        gpuCount: 8,
        gpuMemory: "80Gi",
        gpuInterface: "sxm",
        draftId: "d1",
        org: "org-1"
      })
    ).toBe("/new-deployment/configure?draftId=d1&gpuVendor=nvidia&gpuModel=h100&gpuCount=8&gpuMemory=80Gi&gpuInterface=sxm&org=org-1");
  });

  it("builds an example image path", () => {
    expect(UrlService.configureDeployment({ exampleImage: true })).toBe("/new-deployment/configure?exampleImage=true");
  });
});

describe(UrlService.configureTemplate.name, () => {
  it("builds a template mode URL for each mode", () => {
    expect(UrlService.configureTemplate({ mode: "new" })).toBe("/new-deployment/configure?templateMode=new");
    expect(UrlService.configureTemplate({ mode: "edit", userTemplateId: "tpl-1", draftId: "draft-1" })).toBe(
      "/new-deployment/configure?templateMode=edit&userTemplateId=tpl-1&draftId=draft-1"
    );
    expect(UrlService.configureTemplate({ mode: "new", copyFromTemplateId: "tpl-1", copyFromVersion: 3 })).toBe(
      "/new-deployment/configure?templateMode=new&copyFromTemplateId=tpl-1&copyFromVersion=3"
    );
  });

  it("pins an edit's base version and names the deployment a template is saved from", () => {
    expect(UrlService.configureTemplate({ mode: "edit", userTemplateId: "tpl-1", draftId: "draft-1", baseVersion: 4 })).toBe(
      "/new-deployment/configure?templateMode=edit&userTemplateId=tpl-1&draftId=draft-1&baseVersion=4"
    );
    expect(UrlService.configureTemplate({ mode: "new", draftId: "draft-1", sourceDseq: "1234" })).toBe(
      "/new-deployment/configure?templateMode=new&draftId=draft-1&sourceDseq=1234"
    );
  });
});

describe(UrlService.templates.name, () => {
  it("returns the bare gallery without a category, a search or a view", () => {
    expect(UrlService.templates()).toBe("/templates");
  });

  it("carries the category and the search", () => {
    expect(UrlService.templates("AI - GPU", "llama")).toBe("/templates?category=AI+-+GPU&search=llama");
  });

  it("carries a source and a sort other than the defaults", () => {
    expect(UrlService.templates(null, "", { source: "community", sort: "newest" })).toBe("/templates?source=community&sort=newest");
    expect(UrlService.templates("Games", "", { source: "official", sort: "trending" })).toBe("/templates?category=Games&source=official&sort=trending");
  });

  it("leaves the default source and sort out of the link", () => {
    expect(UrlService.templates(null, "", { source: "all", sort: "popular" })).toBe("/templates");
    expect(UrlService.templates("Games", "", { reservation: "r1" })).toBe("/templates?category=Games&reservation=r1");
    expect(UrlService.templates(null, "x", { source: "all", sort: "newest" })).toBe("/templates?search=x&sort=newest");
    expect(UrlService.templates(null, "x", { source: "official", sort: "popular" })).toBe("/templates?search=x&source=official");
  });
});

describe(UrlService.templatePublisher.name, () => {
  it("builds the publisher page link", () => {
    expect(UrlService.templatePublisher("lambda-garage")).toBe("/template-publishers/lambda-garage");
  });

  it("carries the search and a sort other than the default", () => {
    expect(UrlService.templatePublisher("lambda-garage", { search: "web ui", sort: "newest" })).toBe(
      "/template-publishers/lambda-garage?search=web+ui&sort=newest"
    );
    expect(UrlService.templatePublisher("lambda-garage", { sort: "trending" })).toBe("/template-publishers/lambda-garage?sort=trending");
  });

  it("leaves the default sort and an empty search out of the link", () => {
    expect(UrlService.templatePublisher("lambda-garage", { search: "", sort: "popular" })).toBe("/template-publishers/lambda-garage");
  });

  it("keeps a handle inside its path segment", () => {
    expect(UrlService.templatePublisher("a/b?c#d")).toBe("/template-publishers/a%2Fb%3Fc%23d");
  });
});

describe(UrlService.templatePreviewImage.name, () => {
  it("builds the address of a template's link preview image", () => {
    expect(UrlService.templatePreviewImage("5f0c7f0e-6a51-4a53-9a50-0c1f3f1d2b11")).toBe("/api/og/template/5f0c7f0e-6a51-4a53-9a50-0c1f3f1d2b11");
  });
});

describe(UrlService.templatePublisherPreviewImage.name, () => {
  it("builds the address of a publisher's link preview image", () => {
    expect(UrlService.templatePublisherPreviewImage("lambda-garage")).toBe("/api/og/template-publisher/lambda-garage");
  });

  it("keeps a handle inside its path segment", () => {
    expect(UrlService.templatePublisherPreviewImage("a/b?c#d")).toBe("/api/og/template-publisher/a%2Fb%3Fc%23d");
  });
});

describe(UrlService.myTemplates.name, () => {
  it("returns the My templates page", () => {
    expect(UrlService.myTemplates()).toBe("/templates/mine");
  });
});

describe(UrlService.importApp.name, () => {
  it("returns the page that imports a repository as an App", () => {
    expect(UrlService.importApp()).toBe("/apps/new");
  });

  it("carries the project the App is created in", () => {
    expect(UrlService.importApp({ projectId: "project-1" })).toBe("/apps/new?projectId=project-1");
  });
});

describe(UrlService.app.name, () => {
  it("returns the App page", () => {
    expect(UrlService.app("app-1")).toBe("/apps/app-1");
  });
});

describe(UrlService.appDeployment.name, () => {
  it("returns the page of one deployment of an App", () => {
    expect(UrlService.appDeployment("app-1", "build-1")).toBe("/apps/app-1/deployments/build-1");
  });
});

describe("UrlService.configureDeployment with a template version", () => {
  it("carries the template version on a configure URL", () => {
    expect(UrlService.configureDeployment({ userTemplateId: "tpl-1", templateVersion: 2 })).toBe(
      "/new-deployment/configure?userTemplateId=tpl-1&templateVersion=2"
    );
  });
});

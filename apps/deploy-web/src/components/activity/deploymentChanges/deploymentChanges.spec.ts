import { describe, expect, it } from "vitest";

import { describeDeploymentChanges, readDeploymentChanges, renameTitleOf } from "./deploymentChanges";

describe("deploymentChanges", () => {
  describe(describeDeploymentChanges.name, () => {
    it("names the variables a service gained, got a new value for and lost", () => {
      const detail = describeDeploymentChanges({
        services: [{ service: "web", addedEnv: ["LOG_LEVEL"], changedEnv: ["API_URL"], removedEnv: ["DEBUG"] }]
      });

      expect(detail).toBe("Added LOG_LEVEL, changed API_URL and removed DEBUG in web.");
    });

    it("names the image a service now runs", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web", image: "nginx:1.27" }] })).toBe("Set the image to nginx:1.27 in web.");
    });

    it("names the image a service ran before beside the one it now runs", () => {
      const detail = describeDeploymentChanges({ services: [{ service: "web", image: "nginx:1.27", previousImage: "nginx:1.26" }] });

      expect(detail).toBe("Changed the image from nginx:1.26 to nginx:1.27 in web.");
    });

    it("leaves out the repository path both images share and shortens the commit hashes in their tags", () => {
      const detail = describeDeploymentChanges({
        services: [
          {
            service: "web",
            image: "ghcr.io/acme/ring-web:sha-f7fdaf936bf26e9502f4b19730e4e1987f8fdbef",
            previousImage: "ghcr.io/acme/ring-web:sha-e8b364967dc90d8ae12b820f50785c24e5f119cf",
            settings: ["credentials"]
          }
        ]
      });

      expect(detail).toBe("Changed the image from ring-web:sha-e8b3649 to ring-web:sha-f7fdaf9 and changed the registry credentials in web.");
    });

    it("reads a registry port as part of the repository path", () => {
      const detail = describeDeploymentChanges({
        services: [{ service: "web", image: "localhost:5000/acme/web", previousImage: "localhost:5000/acme/web:1.26" }]
      });

      expect(detail).toBe("Changed the image from web:1.26 to web in web.");
    });

    it("keeps the repository path of images from different repositories", () => {
      const detail = describeDeploymentChanges({
        services: [{ service: "web", image: "ghcr.io/other/web:f7fdaf936bf26e9502f4b19730e4e1987f8fdbef", previousImage: "ghcr.io/acme/web:1" }]
      });

      expect(detail).toBe("Changed the image from ghcr.io/acme/web:1 to ghcr.io/other/web:f7fdaf9 in web.");
    });

    it("names both images in full when their commit hashes shorten to the same text", () => {
      const previousImage = "ghcr.io/acme/web:e8b364967dc90d8ae12b820f50785c24e5f119cf";
      const image = "ghcr.io/acme/web:e8b3649aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

      const detail = describeDeploymentChanges({ services: [{ service: "web", image, previousImage }] });

      expect(detail).toBe(`Changed the image from ${previousImage} to ${image} in web.`);
    });

    it("shortens the commit hash of an image set without a previous one", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web", image: "ghcr.io/acme/web:e8b364967dc90d8ae12b820f50785c24e5f119cf" }] })).toBe(
        "Set the image to ghcr.io/acme/web:e8b3649 in web."
      );
    });

    it.each(["sha_", "v1.2.", "main-"])("shortens a commit hash that follows %s in the tag", prefix => {
      expect(describeDeploymentChanges({ services: [{ service: "web", image: `acme/web:${prefix}e8b364967dc90d8ae12b820f50785c24e5f119cf` }] })).toBe(
        `Set the image to acme/web:${prefix}e8b3649 in web.`
      );
    });

    it.each([
      ["a repository named like a commit hash", "localhost:5000/acme/e8b364967dc90d8ae12b820f50785c24e5f119cf"],
      ["a tag ending in more hex characters than a commit hash has", "acme/web:ae8b364967dc90d8ae12b820f50785c24e5f119cf"]
    ])("leaves %s in full", (_, image) => {
      expect(describeDeploymentChanges({ services: [{ service: "web", image }] })).toBe(`Set the image to ${image} in web.`);
    });

    it("names both images of a digest-pinned change by their short digests", () => {
      const detail = describeDeploymentChanges({
        services: [
          {
            service: "app",
            image: "registry.example.com/apps/app@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc90",
            previousImage: "registry.example.com/apps/app@sha256:5b1f0c2d3e4a5b1f0c2d3e4a5b1f0c2d3e4a5b1f0c2d3e4a5b1f0c2d3e4a5b1f"
          }
        ]
      });

      expect(detail).toBe("Changed the image from sha256:5b1f0c2d3e4a to sha256:a0671da61e98 in app.");
    });

    it("names both images in full when a digest-pinned image moves to another repository", () => {
      const previousImage = "registry.example.com/apps/app@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc90";
      const image = "registry.example.com/moved/app@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc90";

      const detail = describeDeploymentChanges({ services: [{ service: "app", image, previousImage }] });

      expect(detail).toBe(`Changed the image from ${previousImage} to ${image} in app.`);
    });

    it("names an image pinned by digest by its short digest", () => {
      const image = "registry.example.com/apps/0a7bdee5-1ce5-449f-9a9a-cbab6eb149a2@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc90";

      expect(describeDeploymentChanges({ services: [{ service: "app", image }] })).toBe("Set the image to sha256:a0671da61e98 in app.");
    });

    it.each([
      ["a digest followed by more text", "nginx@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc90:latest"],
      ["a digest shorter than 64 hex characters", "nginx@sha256:a0671da61e98c10eb3af6d15645dacd27d19619e2cf084885a6e01881244bc9"],
      ["a digest with uppercase hex", "nginx@sha256:A0671DA61E98C10EB3AF6D15645DACD27D19619E2CF084885A6E01881244BC90"]
    ])("names an image with %s in full", (_case, image) => {
      expect(describeDeploymentChanges({ services: [{ service: "web", image }] })).toBe(`Set the image to ${image} in web.`);
    });

    it("names the settings a service changed in words", () => {
      const detail = describeDeploymentChanges({
        services: [{ service: "web", settings: ["command", "args", "credentials", "expose", "storage"] }]
      });

      expect(detail).toBe("Changed the command, the arguments, the registry credentials and 2 more in web.");
    });

    it("names the exposed ports and storage a service changed", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web", settings: ["expose", "storage"] }] })).toBe(
        "Changed the exposed ports and the storage in web."
      );
    });

    it("leaves out a setting this app has no words for", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web", settings: ["gpu", "command"] }] })).toBe("Changed the command in web.");
    });

    it("counts the variables past the third rather than naming them", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web", changedEnv: ["A", "B", "C", "D", "E"] }] })).toBe("Changed A, B, C and 2 more in web.");
    });

    it("names every kind of change to a service in one sentence", () => {
      const detail = describeDeploymentChanges({
        services: [{ service: "web", image: "nginx:1.27", addedEnv: ["A"], changedEnv: ["B"], removedEnv: ["C"], settings: ["command"] }]
      });

      expect(detail).toBe("Set the image to nginx:1.27, added A, changed B, removed C and changed the command in web.");
    });

    it("gives each service its own sentence", () => {
      const detail = describeDeploymentChanges({
        services: [
          { service: "web", changedEnv: ["API_URL"] },
          { service: "api", image: "node:22" }
        ]
      });

      expect(detail).toBe("Changed API_URL in web. Set the image to node:22 in api.");
    });

    it("names a rename made beside the services it changed first", () => {
      const detail = describeDeploymentChanges({ name: { from: "web", to: "web-update" }, services: [{ service: "web", changedEnv: ["API_URL"] }] });

      expect(detail).toBe("Renamed from “web”. Changed API_URL in web.");
    });

    it("names a deployment that had no name before", () => {
      expect(describeDeploymentChanges({ name: { from: null, to: "web-update" } })).toBe("Named “web-update”.");
    });

    it("names nothing for a service whose changes name nothing", () => {
      expect(describeDeploymentChanges({ services: [{ service: "web" }] })).toBeUndefined();
    });

    it("names nothing when there are no changes", () => {
      expect(describeDeploymentChanges(undefined)).toBeUndefined();
      expect(describeDeploymentChanges({})).toBeUndefined();
    });
  });

  describe(renameTitleOf.name, () => {
    it("names the names before and after", () => {
      expect(renameTitleOf({ from: "web", to: "web-update" })).toBe("Renamed “web” to “web-update”");
    });

    it("names only the new name of a deployment that had none", () => {
      expect(renameTitleOf({ from: null, to: "web-update" })).toBe("Named a deployment “web-update”");
    });
  });

  describe(readDeploymentChanges.name, () => {
    it("reads changes in the shape the api writes", () => {
      const changes = {
        name: { from: "web", to: "web-update" },
        services: [{ service: "web", image: "nginx:1.27", previousImage: "nginx:1.26", changedEnv: ["API_URL"] }]
      };

      expect(readDeploymentChanges(changes)).toEqual(changes);
    });

    it("reads nothing from a value of another shape", () => {
      expect(readDeploymentChanges("API_URL")).toBeUndefined();
      expect(readDeploymentChanges({ services: [{ changedEnv: ["API_URL"] }] })).toBeUndefined();
      expect(readDeploymentChanges(undefined)).toBeUndefined();
    });
  });
});

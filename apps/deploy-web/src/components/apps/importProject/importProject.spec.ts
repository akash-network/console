import { describe, expect, it, onTestFinished, vi } from "bun:test";

import { recallImportProject, rememberImportProject } from "./importProject";

describe("importProject", () => {
  it("recalls the project an import was started in", () => {
    setup();

    rememberImportProject("project-1");

    expect(recallImportProject()).toBe("project-1");
    expect(window.sessionStorage.getItem("gitImportProjectId")).toBe("project-1");
  });

  it("forgets an earlier project when an import starts outside any project", () => {
    setup();
    rememberImportProject("project-1");

    rememberImportProject(undefined);

    expect(recallImportProject()).toBeUndefined();
  });

  it("recalls nothing when no import was started", () => {
    setup();

    expect(recallImportProject()).toBeUndefined();
  });

  it("carries on without a project where session storage is not available", () => {
    setup();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    onTestFinished(() => {
      setItem.mockRestore();
      getItem.mockRestore();
    });

    expect(() => rememberImportProject("project-1")).not.toThrow();
    expect(recallImportProject()).toBeUndefined();
  });

  function setup() {
    window.sessionStorage.clear();
    onTestFinished(() => window.sessionStorage.clear());
  }
});

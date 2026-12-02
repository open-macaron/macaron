import { KeyTarget } from "@open-macaron/contracts";
import { describe, expect, it } from "vitest";
import { violates } from "../../src/db/constraint.ts";
import { targetsOf } from "../../src/keys/llm-keys.service.ts";

describe("KeyTarget", () => {
  it("takes an organisation or a repository, lowercased", () => {
    expect(KeyTarget.parse(" Podman-Desktop ")).toBe("podman-desktop");
    expect(KeyTarget.parse("Podman-Desktop/Extension.Bootc_2")).toBe("podman-desktop/extension.bootc_2");
    expect(KeyTarget.parse("a".repeat(39))).toBe("a".repeat(39));
    expect(KeyTarget.parse(`o/${"r".repeat(100)}`)).toBe(`o/${"r".repeat(100)}`);
  });

  it("refuses what GitHub wouldn't name", () => {
    for (const target of ["", "-org", "org-", "a".repeat(40), `o/${"r".repeat(101)}`, "a/b/c", "org/", "/repo", "org name", "@org"]) expect(KeyTarget.safeParse(target).success, target).toBe(false);
  });
});

describe("targetsOf", () => {
  it("names a repository and its organisation, lowercase", () => {
    expect(targetsOf("Podman-Desktop/Extension-Bootc")).toEqual({ repo: "podman-desktop/extension-bootc", org: "podman-desktop" });
  });

  it("refuses what isn't a repository", () => {
    expect(() => targetsOf("podman-desktop")).toThrow(/not a repository/);
    expect(() => targetsOf("/repo")).toThrow(/not a repository/);
  });
});

describe("violates", () => {
  const refused = Object.assign(new Error("insert or update violates foreign key constraint"), { code: "23503", constraint: "runs_llm_key_id_llm_keys_id_fkey" });

  it("finds the constraint in the error, or in a cause Drizzle wrapped it in", () => {
    expect(violates(refused, "runs_llm_key_id_llm_keys_id_fkey")).toBe(true);
    expect(violates(new Error("Failed query", { cause: refused }), "runs_llm_key_id_llm_keys_id_fkey")).toBe(true);
  });

  it("is false for another constraint, another error, or no error at all", () => {
    expect(violates(refused, "runs_thread_id_threads_id_fkey")).toBe(false);
    expect(violates(new Error("connection lost"), "runs_llm_key_id_llm_keys_id_fkey")).toBe(false);
    expect(violates("not an error", "runs_llm_key_id_llm_keys_id_fkey")).toBe(false);
  });
});

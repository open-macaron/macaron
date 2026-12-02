import { AddLlmKey, LlmKeyName } from "@open-macaron/contracts";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { NotPublicAddress, publicHttpsGet, publicLookup } from "../../src/keys/key-check.ts";

const KEY = "sk-ant-secret-0000000000001234";

function lookupOf(host: string): Promise<{ error: Error | null; address: unknown }> {
  return new Promise((resolve) => {
    publicLookup(host, { all: true }, (error, address) => {
      resolve({ error, address });
    });
  });
}

describe("publicHttpsGet", () => {
  it("never connects to a private address, whatever DNS answered before", async () => {
    // A server on loopback: the connection's own lookup refuses it before any byte is sent.
    let reached = false;
    const server = createServer((_request, response) => {
      reached = true;
      response.end("{}");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port }: AddressInfo = tcpAddress(server.address());
    await expect(publicHttpsGet(`https://localhost:${String(port)}/v1/models`, { "x-api-key": KEY })).rejects.toBeInstanceOf(NotPublicAddress);
    expect(reached).toBe(false);
    server.close();
  });

  it("refuses a host resolving to loopback", async () => {
    expect((await lookupOf("localhost")).error).toBeInstanceOf(NotPublicAddress);
  });
});

describe("AddLlmKey", () => {
  it("never repeats a refused key in its errors", () => {
    const result = AddLlmKey.safeParse({ name: "Work", endpointId: "0a8c5f8e-7a51-4c8e-9a4e-3f1d2b6c7d8e", key: "sk-ant secret with spaces 1234" });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain("secret");
  });
});

describe("LlmKeyName", () => {
  it("takes words, digits and a little punctuation", () => {
    expect(LlmKeyName.parse("  Red Hat work_2.0-b ")).toBe("Red Hat work_2.0-b");
    expect(LlmKeyName.parse("Café")).toBe("Café");
  });

  it("refuses what GitHub would render as more than a name", () => {
    for (const name of ["@octocat", "[x](https://example.test)", "**bold**", "a`b", "<b>", "", " -x"]) expect(LlmKeyName.safeParse(name).success, name).toBe(false);
  });
});

function tcpAddress(address: string | AddressInfo | null): AddressInfo {
  if (address === null || typeof address === "string") throw new Error("expected a TCP address");
  return address;
}

import { lookup as dnsLookup } from "node:dns";
import { get } from "node:https";
import type { LookupFunction } from "node:net";
import type { HttpGet } from "@open-macaron/providers";
import { isPublicAddress } from "../endpoints/public-address.ts";

/** The host resolved to an address keys must never be sent to. */
export class NotPublicAddress extends Error {
  override readonly name = "NotPublicAddress";
}

export class ProbeTimeout extends Error {
  override readonly name = "ProbeTimeout";
}

export class AnswerTooLarge extends Error {
  override readonly name = "AnswerTooLarge";
}

const TIMEOUT_MS = 10_000;
const MAX_BODY_BYTES = 1_000_000;
/** What a provider may ask for at most: a provider's whole catalog is a few MB. */
const MAX_BODY_BYTES_CEILING = 16_000_000;

/**
 * Resolves like the system does, then refuses unless every address is public. Given to the
 * connection itself, so the addresses checked are the ones connected to: a DNS answer can't
 * change in between.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { all: true, order: "verbatim" }, (error, addresses) => {
    if (error !== null) {
      callback(error, "", 4);
      return;
    }
    const [first] = addresses;
    if (first === undefined || addresses.some(({ address }) => !isPublicAddress(address))) {
      callback(new NotPublicAddress(`${hostname} resolves to a private or reserved address`), "", 4);
      return;
    }
    if (options.all === true) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** node:https, connecting only to public addresses, following no redirect, bounded in time and size. */
export const publicHttpsGet: HttpGet = (url, headers, options) =>
  new Promise((resolve, reject) => {
    const maxBytes = Math.min(options?.maxBytes ?? MAX_BODY_BYTES, MAX_BODY_BYTES_CEILING);
    const request = get(url, { headers, lookup: publicLookup }, (response) => {
      const chunks: Buffer[] = [];
      let size = 0;
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) request.destroy(new AnswerTooLarge());
        else chunks.push(chunk);
      });
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") });
      });
      response.on("error", reject);
    });
    const deadline = setTimeout(() => request.destroy(new ProbeTimeout()), TIMEOUT_MS);
    request.on("close", () => {
      clearTimeout(deadline);
    });
    request.on("error", reject);
  });

import type { Mode } from "@open-macaron/contracts/mode";

export interface ModeInfo {
  /** As users type it after the bot's mention. */
  readonly command: string;
  readonly description: string;
}

/** Every mode as the key page names it, Exhaustive: a new mode doesn't compile without one. */
export const modeInfo: Readonly<Record<Mode, ModeInfo>> = {
  triage: { command: "triage", description: "A bare mention: reads the thread, replies or asks." },
  plan: { command: "plan", description: "Writes an implementation plan." },
  implement: { command: "implement", description: "Opens a pull request from its fork." },
  address_review: { command: "address-review", description: "Answers review comments on its pull request." },
  reproduce: { command: "reproduce", description: "Reproduces a reported bug." },
  verify: { command: "verify", description: "Tries a fix and reports whether the issue is gone." },
  retro: { command: "remember", description: "Proposes a lesson to the knowledge base." },
  review: { command: "review", description: "Checks a pull request against the knowledge rules, and the rule checks of full-review." },
  full_review: { command: "full-review", description: "The verify session of a full review; its rules are checked on the review pick." },
};

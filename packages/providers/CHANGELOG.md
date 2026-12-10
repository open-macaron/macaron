# @open-macaron/providers

## 0.2.2

### Patch Changes

- Updated dependencies [ae72260]
  - @open-macaron/contracts@0.27.0

## 0.2.1

### Patch Changes

- 64cc373: OpenRouter: a model whose reasoning, image or audio tokens cost no more than the output or input tokens Bifrost bills them as is priced, rather than refused (Gemini 4 Neon, among 8).

## 0.2.0

### Minor Changes

- 69e2bba: OpenRouter as an endpoint provider: an administrator approves it with a name, its models and prices come from OpenRouter's public catalog (synced daily or on demand, per-token prices only, above a floor), and runs use slash-free names aliased to OpenRouter's ids. Bifrost's price overrides now match the upstream model id, endpoints are unique per provider and base URL, and comments show model names as runs send them.

### Patch Changes

- Updated dependencies [69e2bba]
  - @open-macaron/contracts@0.26.0

## 0.1.1

### Patch Changes

- Updated dependencies [96837ff]
  - @open-macaron/contracts@0.25.0

## 0.1.0

### Minor Changes

- 19f09c4: Each LLM endpoint has its own catalog of models and prices, instead of one global price list. A new package, `@open-macaron/providers`, holds what differs between kinds of endpoint (this release has one, `generic`: models and prices uploaded by an administrator as a `pricing.json`). Prices are kept with their history, a run records the models and prices it was minted with (`run_models`), and settlement reads them instead of the live list. Administrators approve an endpoint with its pricing, and see, upload and choose what each endpoint offers on its own page. The migration gives every existing endpoint today's `pricing.json` and the configuration's models as defaults, so runs cost what they did; `LLM_PRICING_FILE` is no longer read.

### Patch Changes

- Updated dependencies [19f09c4]
  - @open-macaron/contracts@0.24.0

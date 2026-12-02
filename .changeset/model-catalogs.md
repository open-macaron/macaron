---
"@open-macaron/contracts": minor
"@open-macaron/controller": minor
"@open-macaron/providers": minor
"@open-macaron/web": minor
---

Each LLM endpoint has its own catalog of models and prices, instead of one global price list. A new package, `@open-macaron/providers`, holds what differs between kinds of endpoint (this release has one, `generic`: models and prices uploaded by an administrator as a `pricing.json`). Prices are kept with their history, a run records the models and prices it was minted with (`run_models`), and settlement reads them instead of the live list. Administrators approve an endpoint with its pricing, and see, upload and choose what each endpoint offers on its own page. The migration gives every existing endpoint today's `pricing.json` and the configuration's models as defaults, so runs cost what they did; `LLM_PRICING_FILE` is no longer read.

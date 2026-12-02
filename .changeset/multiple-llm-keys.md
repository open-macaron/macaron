---
"@open-macaron/contracts": minor
"@open-macaron/controller": minor
"@open-macaron/web": minor
---

Users can save several LLM keys (up to 10, each named). Their default key pays for every run, except on the organisations and repositories they set another key for: a repository wins over its organisation. Monthly caps, in dollars and in tokens on free models, are now per key. Deleting a key sends what it paid for back to the default, and the key page warns about it first. A migration turns each existing key into its user's default, carrying over the user's caps. `/v1/me/llm-key`, `/v1/me/month` and `/v1/me/monthly-cap` are replaced by `/v1/me/llm-keys` and `/v1/me/llm-key-targets`.

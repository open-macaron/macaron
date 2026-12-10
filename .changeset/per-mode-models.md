---
"@open-macaron/contracts": minor
"@open-macaron/controller": minor
"@open-macaron/web": minor
---

Pick a key's model per mode: plan and implement on one model, review and verify on another. A mode without a pick runs on the key's model; the review model becomes the `review` pick, which also checks a full review's rules. The release carries a migration: take a production dump before merging it.

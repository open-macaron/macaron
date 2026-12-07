---
"@open-macaron/agent-cli": patch
---

An implement run ends its pull request's body with `Fixes #<issue>` when the change resolves the issue, so GitHub closes it on merge (`Related to #<issue>` when it covers only part of it).

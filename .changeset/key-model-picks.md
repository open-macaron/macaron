---
"@open-macaron/contracts": minor
"@open-macaron/controller": minor
"@open-macaron/web": minor
---

Models are picked per key, among what the key's endpoint offers: a model, a fast model and a review model, each left blank for the endpoint's default, which an administrator sets on the endpoint's page. The database keeps a key's picks on its endpoint, and replacing a key keeps its endpoint and picks: a key for another endpoint is another key. A run whose picked or default model is no longer offered at a price is refused, naming the key and the model. The migration copies each user's picks onto their keys where the endpoint offers them; `GET/PUT /v1/me/models` are gone, and the configuration's `model`, `fastModel` and `routerModel` are ignored (still accepted until open-macaron/config drops them).

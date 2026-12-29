---
default: patch
---

# Settings, Version shows how an update really ended and why it failed

- An update whose new release runs shows as done, also when the state file says `failed` or the update process died.
- `update` removes the state of the update before it. When an update that the app asked for cannot write its state,
  `tatl-requests` removes the request after 10 seconds, so the app does not say that the server did not start it.
- The reason of a failed update says that the new release did not start well and whether going back worked. Another
  failure gives the last error line of the release. The reason starts with a capital letter.

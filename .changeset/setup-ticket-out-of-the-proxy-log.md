---
default: patch
---

# The setup keeps its sign-in ticket out of the logs of the proxy

The setup page now sends the ticket of the sign-in in the body of a form POST to `/setup/signin`, not in the address.
A link to `/setup/signin?ticket=...` does not work any more.

---
default: minor
---

# The server starts an update when an admin asks the web host for it

The new service `tatl-requests` runs as root. When the web host leaves the empty file
`/var/lib/tatl/requests/update`, the service runs `update`. It removes every other file, link or folder there, and
a request that is older than 2 minutes. An update goes to its end when the service stops or restarts. A new install
and an update of an earlier release both set the service up. When that fails, a warning shows and the install or
update goes on.

**Migration: safe**

Nothing to do: `update` adds the folder and the service.

---
default: minor
---

# The server has routes for an admin to start an update

`GET /api/update` gives the release that runs, a newer release and how an update goes. `POST /api/update` leaves a
request for the server to update. Only an admin can call them. A server that was installed without the folder
`/var/lib/tatl/requests` answers that it cannot update itself.

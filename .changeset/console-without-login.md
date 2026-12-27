---
default: minor
---

# The console of the container opens as root without a login

After an install or `update`, the console of the container in Proxmox shows a root shell, so `update` works there. It asked for a name and a password before, and root has none. Whoever may open the console in Proxmox (`VM.Console`) is root in the container. A new service, `tatl-console`, keeps this after a restart of the container.

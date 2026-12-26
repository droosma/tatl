---
default: minor
---

# The Proxmox install asks four questions and ends with the setup link

The guided install asks the container id, the storage, the network and the backup. It no longer asks the host name,
the proxy address, the port, GitHub or the allowed users. The install ends with a link for your home network, valid
for 24 hours, and the rest is set up in the browser. The port is 8080.

`--yes` without a terminal needs only `var_ctid` and ends with the link.

With `TATL_HOSTNAME`, `TATL_NGINX_IP`, `TATL_GH_CLIENT_ID`, `TATL_GH_CLIENT_SECRET` and `TATL_ALLOWED_USERS` the
install needs no browser. Some of the five without the others now stop the script, so an install with GitHub values
left empty, or with an empty allow-list, is no longer possible. The list "Steps that are left" is gone.

A release without the setup in the browser (up to v0.3.0) installs only with the five variables. The script stops
before it creates anything.

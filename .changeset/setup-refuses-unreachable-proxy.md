---
default: patch
---

# The setup refuses a proxy address that cannot reach Tatl

Step 1 of the setup in the browser now asks for the IPv4 address of the proxy. It refuses an IPv6 address and an
IPv4 address that is not `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or loopback. It stores an IPv4 address in
IPv6 form (`::ffff:192.168.1.5`) as its IPv4 form.

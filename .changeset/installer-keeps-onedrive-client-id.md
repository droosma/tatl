---
default: patch
---

# The installer keeps an own OneDrive client id

A second run of `tatl-install.sh` keeps the line `OneDrive__ClientId` in `/etc/tatl/tatl.env`. `TATL_ONEDRIVE_CLIENT_ID`, in the environment or the answers file, sets or changes it. A value that is not a GUID, also in the present file, stops the installer before any change.

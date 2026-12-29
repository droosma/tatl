---
default: patch
---

# The Version page shows the end of an update also after a lost connection

The page now cancels a request that gets no full answer in 15 seconds. Before, such requests could stay open until the
browser sent no new ones.

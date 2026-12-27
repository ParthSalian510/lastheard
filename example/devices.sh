#!/bin/sh
# Six made-up devices. fw-branch-2 stops after QUIET_AFTER seconds.
began=$(date +%s)
while true; do
  for name in fw-branch-1 fw-branch-2 web01 web02 db01 dns01; do
    if [ "$name" = fw-branch-2 ] && [ $(($(date +%s) - began)) -gt "$QUIET_AFTER" ]; then continue; fi
    echo "<14>$(date '+%b %e %H:%M:%S') $name app: made-up line" | nc -u -w 1 fluent-bit 5140 &
  done
  sleep 3
done

#!/bin/sh
# Physics regression tests for the diary entrance. Needs Node 18+ and Python 3 with shapely (pip install shapely).
set -e
cd "$(dirname "$0")"
mkdir -p out && node geo_gen.js && python3 geo_check.py          # collision geometry vs. exact distances (4000 random shape pairs)
node run_scen.js && python3 check_scen.py        # the entrance scenarios at several frame rates, regular and irregular

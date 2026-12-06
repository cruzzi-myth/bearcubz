#!/bin/sh
# Release regression check: the GitHub Pages artifact must contain every public
# application. Runs in .github/workflows/pages.yml on the staged _site/ folder
# (the exact content that is uploaded), and can be run locally on a downloaded
# artifact:  sh infra/pages/verify-artifact.sh <site-dir> [<repo-root>]
#
# Why: SIGNAL RADIØ (1b9752b) was committed but served as 404 because the
# workflow publishes only allow-listed folders. A green push and a green
# workflow run are not proof that an application is live.
#
# 1. Every required entry point below must exist in the artifact.
# 2. Every top-level repository folder that contains an index.html must either
#    be published or be listed in EXCLUDED (source folders, *-app, are excluded
#    automatically). A new site folder therefore fails the deploy until it is
#    deliberately published or excluded.
set -eu
SITE="$1"
REPO="${2:-.}"

REQUIRED="
index.html
404.html
CNAME
events/index.html
oracle/index.html
package-resume/index.html
passport/index.html
portal/index.html
signal-lost/index.html
signal-radio/index.html
signal-radio/sitemap.xml
signal-radio/liquid-hour/index.html
signal-radio/brotech/index.html
signal-radio/cyber-toxic/index.html
signal-radio/moon-racer/index.html
signal-radio/aaa/index.html
universe/index.html
vote/index.html
"
# Top-level folders with an index.html that are deliberately NOT published.
EXCLUDED=""

fail=0
for f in $REQUIRED; do
  if [ ! -e "$SITE/$f" ]; then echo "MISSING from Pages artifact: $f"; fail=1; fi
done

for d in "$REPO"/*/; do
  name=$(basename "$d")
  [ -f "$d/index.html" ] || continue
  case "$name" in *-app|_*) continue ;; esac
  case " $EXCLUDED " in *" $name "*) continue ;; esac
  if [ ! -f "$SITE/$name/index.html" ]; then
    echo "UNPUBLISHED site folder: $name/ (add it to the workflow allowlist, or to EXCLUDED in this script)"
    fail=1
  fi
done

ls "$SITE"/portal/assets/commandCenter-*.js >/dev/null 2>&1 || { echo "MISSING: portal Command Center chunk"; fail=1; }

if [ "$fail" -ne 0 ]; then echo "Pages artifact check: FAILED"; exit 1; fi
echo "Pages artifact check: PASSED"

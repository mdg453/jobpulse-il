#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

UPSTREAM_REPO="mdg453/jobpulse-il"

print_help() {
  cat <<'EOF'
JobPulse IL (ג'וב-פולס IL) — סקריפט התקנה ודיפלוי בקליק

שימוש:
  ./scripts/deploy.sh               תפריט אינטראקטיבי לבחירת מסלול התקנה
  ./scripts/deploy.sh --local       התקנה והרצה מקומית מלאה (שרת + Playwright + SQLite)
  ./scripts/deploy.sh --github-pages דיפלוי אישי חינמי ל-GitHub Pages דרך Fork
  ./scripts/deploy.sh --docker      התקנה והרצה בקונטיינר Docker המקומי
  ./scripts/deploy.sh --help        הצגת עזרה זו

פרטיות ואבטחה:
  - מפתח ה-Gemini API, קורות החיים ומסד הנתונים נשמרים מקומית אצלך בלבד (.env בהרשאות 600 ותיקיית data/ בהרשאות 700),
    ומוחרגים ב-.gitignore כך שלעולם לא יעלו ל-GitHub.
EOF
}

ensure_local_env() {
  mkdir -p "$ROOT_DIR/data"
  chmod 700 "$ROOT_DIR/data"

  if [ ! -f "$ROOT_DIR/.env" ]; then
    cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
    chmod 600 "$ROOT_DIR/.env"
    echo "נוצר קובץ .env מקומי ומאובטח (chmod 600)."
  else
    chmod 600 "$ROOT_DIR/.env"
  fi

  local existing_key
  existing_key="$(grep -E '^GEMINI_API_KEY=' "$ROOT_DIR/.env" | head -n1 | cut -d'=' -f2- || true)"
  if [ -z "$existing_key" ] && [ -t 0 ]; then
    echo ""
    echo "הזנת מפתח Google Gemini API (חינם מ-https://aistudio.google.com/apikey)."
    echo "המפתח נשמר מקומית ב-.env בלבד ואינו מוצג על המסך (לחץ Enter לדילוג — ניתן להזין גם מתוך ההגדרות באתר):"
    read -rsp "GEMINI_API_KEY: " input_key || true
    echo ""
    if [ -n "${input_key:-}" ]; then
      if grep -qE '^GEMINI_API_KEY=' "$ROOT_DIR/.env"; then
        node -e '
          const fs = require("fs");
          const p = process.argv[1];
          const k = process.argv[2];
          const text = fs.readFileSync(p, "utf8");
          const updated = text.replace(/^GEMINI_API_KEY=.*$/m, "GEMINI_API_KEY=" + k);
          fs.writeFileSync(p, updated, { mode: 0o600 });
        ' "$ROOT_DIR/.env" "$input_key"
      else
        printf '\nGEMINI_API_KEY=%s\n' "$input_key" >> "$ROOT_DIR/.env"
      fi
      chmod 600 "$ROOT_DIR/.env"
      echo "המפתח נשמר באופן מאובטח ומקומי ב-.env."
    fi
  fi
}

deploy_local() {
  echo "=== מתקין ומפעיל סביבה מקומית מלאה (JobPulse IL) ==="

  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "שגיאה: נדרש Node.js (גרסה 20 ומעלה) ו-npm."
    exit 1
  fi

  local node_major
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if [ "$node_major" -lt 20 ]; then
    echo "שגיאה: נמצא Node.js v$node_major — נדרש Node 20 ומעלה."
    exit 1
  fi

  echo "1/4 מתקין חבילות..."
  npm run install:all

  echo "2/4 מתקין דפדפן Playwright Chromium לסריקת לוחות ישראליים והגשה..."
  npx --prefix backend playwright install chromium

  echo "3/4 מגדיר סביבה פרטית ומאובטחת (.env + data/)..."
  ensure_local_env

  echo "4/4 בונה את השרת והממשק..."
  npm run build

  echo ""
  echo "הכל מוכן! קורות החיים, המפתח והנתונים שלך נשמרים מקומית בלבד בתיקיית data/ וב-.env."
  echo "מפעיל כעת את המערכת:"
  echo "  ממשק האתר: http://localhost:5173"
  echo "  שרת API:   http://localhost:3001"
  echo ""
  exec npm run dev
}

deploy_github_pages() {
  echo "=== פריסה חינמית של עותק אישי ל-GitHub Pages ==="

  if ! command -v gh >/dev/null 2>&1; then
    echo "כלי GitHub CLI (gh) לא מותקן. אפשר להתקין עם: brew install gh"
    echo "או לעשות ידנית בדפדפן ב-2 צעדים:"
    echo "  1. Fork לכתובת https://github.com/$UPSTREAM_REPO"
    echo "  2. הפעלת Settings -> Pages -> Source: GitHub Actions"
    exit 1
  fi

  if ! gh auth status >/dev/null 2>&1; then
    echo "נדרשת התחברות ל-GitHub CLI. מריץ gh auth login..."
    gh auth login
  fi

  local gh_user repo_slug
  gh_user="$(gh api user --jq '.login')"
  repo_slug="$gh_user/jobpulse-il"

  if gh repo view "$repo_slug" >/dev/null 2>&1; then
    echo "נמצא Fork קיים אצלך: $repo_slug"
  else
    echo "יוצר Fork אישי לחשבון $gh_user..."
    gh repo fork "$UPSTREAM_REPO" --clone=false
    sleep 3
  fi

  echo "מפעיל GitHub Pages (GitHub Actions)..."
  if ! gh api -X POST "repos/$repo_slug/pages" -f "build_type=workflow" >/dev/null 2>&1; then
    gh api -X PUT "repos/$repo_slug/pages" -f "build_type=workflow" >/dev/null 2>&1 || true
  fi

  echo "מפעיל בנייה ופריסה ראשונית..."
  gh workflow run deploy-pages.yml --repo "$repo_slug" || true

  echo ""
  echo "העותק האישי שלך בהכנה (ייתכן שייקח 2-4 דקות עד להופעה הראשונה)!"
  echo "כתובת האתר שלך: https://${gh_user}.github.io/jobpulse-il/"
  echo "הערת פרטיות: שום מפתח API או קורות חיים אינם נשמרים ב-GitHub —"
  echo "כל משתמש מזין מפתח Gemini ושומר את קורות החיים מקומית בדפדפן שלו בלבד (localStorage)."
}

deploy_docker() {
  echo "=== התקנה והרצה מקומית עם Docker ==="

  if ! command -v docker >/dev/null 2>&1; then
    echo "שגיאה: Docker לא נמצא במערכת."
    exit 1
  fi

  ensure_local_env
  docker compose up -d --build

  echo ""
  echo "המערכת רצה בקונטיינר מקומי בכתובת: http://localhost:3001"
  echo "הנתונים והמפתח נשמרים מקומית אצלך בלבד."
}

case "${1:-}" in
  --local)
    deploy_local
    ;;
  --github-pages)
    deploy_github_pages
    ;;
  --docker)
    deploy_docker
    ;;
  --help|-h)
    print_help
    exit 0
    ;;
  "")
    echo "=============================================="
    echo "  ג'וב-פולס IL (JobPulse IL) — אשף התקנה"
    echo "=============================================="
    echo "1) הרצה מקומית מלאה (מומלץ — כולל כל הלוחות הישראליים + Playwright + SQLite)"
    echo "2) פריסה אישית חינמית ל-GitHub Pages (ללא שרת)"
    echo "3) הרצה בקונטיינר Docker מקומי"
    echo "4) יציאה"
    echo ""
    read -rp "בחר אפשרות [1-4]: " choice
    case "$choice" in
      1) deploy_local ;;
      2) deploy_github_pages ;;
      3) deploy_docker ;;
      *) echo "יציאה."; exit 0 ;;
    esac
    ;;
  *)
    echo "דגל לא מוכר: $1"
    print_help
    exit 1
    ;;
esac

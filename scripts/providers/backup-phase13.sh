
#!/usr/bin/env bash

set -euo pipefail
umask 077

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"

BRANCH="$(git branch --show-current)"

if [ "$BRANCH" != "mobile-print-infrastructure" ]; then
    echo "FAIL - Unexpected branch: $BRANCH"
    exit 1
fi

BACKUP="$HOME/MintRadar-backups/provider-phase13-$(date +%Y%m%d-%H%M%S)"

FILES=(
    lib/providers/cache-key.ts
    lib/providers/errors.ts
    lib/providers/types.ts
    lib/providers/service.ts
    lib/providers/supabase-rpc.ts
    scripts/providers/cache-key.test.ts
    scripts/providers/errors.test.ts
    scripts/providers/service.test.ts
    scripts/providers/security.test.ts
    scripts/providers/service-security.test.ts
    scripts/providers/rpc-security.test.ts
    scripts/providers/integration.test.ts
    scripts/providers/integration-authorization.test.ts
    scripts/providers/integration-quota.test.ts
    scripts/providers/integration-aggregate.test.ts
    scripts/providers/integration-stale.test.ts
)

echo ""
echo "===== PHASE 13 BACKUP PREFLIGHT ====="

for FILE in "${FILES[@]}"; do
    if [ ! -f "$FILE" ]; then
        echo "FAIL - Missing source file: $FILE"
        exit 1
    fi
    echo "PASS - Source exists: $FILE"
done

mkdir -p "$HOME/MintRadar-backups"
mkdir "$BACKUP"

mkdir -p "$BACKUP/lib/providers"
mkdir -p "$BACKUP/scripts/providers"

echo ""
echo "===== COPYING INFRASTRUCTURE ====="

for FILE in "${FILES[@]}"; do
    cp "$FILE" "$BACKUP/$FILE"
    echo "PASS - Copied: $FILE"
done

git branch --show-current > "$BACKUP/BRANCH.txt"
git rev-parse HEAD > "$BACKUP/COMMIT.txt"
git status --short > "$BACKUP/WORKING-TREE.txt"

printf '%s\n' "${FILES[@]}" > "$BACKUP/SOURCE-FILES.txt"

shasum -a 256 "${FILES[@]}" > "$BACKUP/SHA256SUMS.txt"

echo ""
echo "===== VERIFYING BACKUP CHECKSUMS ====="

(
    cd "$BACKUP"
    shasum -a 256 -c SHA256SUMS.txt
)

echo ""
echo "===== VERIFYING ORIGINAL SOURCE CHECKSUMS ====="

shasum -a 256 -c "$BACKUP/SHA256SUMS.txt"

INFRA_COUNT="$(find "$BACKUP/lib/providers" -type f -name '*.ts' | wc -l | tr -d '[:space:]')"

TEST_COUNT="$(find "$BACKUP/scripts/providers" -type f -name '*.ts' | wc -l | tr -d '[:space:]')"

if [ "$INFRA_COUNT" -ne 5 ] || [ "$TEST_COUNT" -ne 11 ]; then
    echo "FAIL - Unexpected backup file counts"
    exit 1
fi

echo ""
echo "===== PHASE 13 BACKUP SUMMARY ====="
echo "Backup location: $BACKUP"
echo "Infrastructure files: $INFRA_COUNT"
echo "Test files: $TEST_COUNT"
echo "Total TypeScript files: ${#FILES[@]}"
echo "Current branch: $BRANCH"
echo "PASS - PHASE 13 BACKUP VERIFIED"

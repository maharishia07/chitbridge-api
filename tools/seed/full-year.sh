#!/bin/sh
# tools/seed/full-year.sh — run tools/seed/full-year.cjs ON a SIT box (the box's own api image + the checkout's tools overlaid), against one database of the box's Postgres.
# ON the box:  sh full-year.sh trialdb                      (a schema-only copy of the live database, named bm_fullyear: for trial runs; add only)
#              sh full-year.sh run <database> <AU|NZ> <shop> "<Shop name>" [seed] [firm]   (database = bm_fullyear for a trial, chitbridge for the shops the walk opens)
# Needs ~/fullyear/tools/seed/{full-year.cjs,full-year-plan.cjs,seed-e.cjs} (scp'd from the branch). Never run on a box nobody booked. Output: ~/fullyear/out/<shop>.log
set -eu
W=$HOME/fullyear; cd $W; mkdir -p out
APIC=cbgrund-api-1; DBC=cbgrund-db-1; NET=cbgrund_default
IMG=$(docker inspect -f '{{.Image}}' $APIC)
DBURL=$(docker exec $APIC printenv DATABASE_URL)
PW=$(docker exec $DBC printenv POSTGRES_PASSWORD)
urlfor() { DBURL="$DBURL" PW="$PW" NAME="$1" ADMINU="${2:-}" docker run --rm -e DBURL -e PW -e NAME -e ADMINU node:22-alpine node -e "const u=new URL(process.env.DBURL);u.pathname='/'+process.env.NAME;u.search='';if(process.env.ADMINU){u.username='postgres';u.password=process.env.PW}console.log(u.toString())"; }
case "$1" in
trialdb)
  docker exec $DBC psql -U postgres -d postgres -Atc "select 1 from pg_database where datname='bm_fullyear'" | grep -q 1 && { echo "bm_fullyear exists (add only)"; exit 0; }
  docker exec $DBC psql -U postgres -d postgres -c "CREATE DATABASE bm_fullyear OWNER cb_app" >/dev/null
  docker exec $DBC pg_dump -U postgres -s chitbridge | docker exec -i $DBC psql -U postgres -d bm_fullyear -q >/dev/null 2>$W/out/trialdb.err || true
  docker exec $DBC psql -U postgres -d bm_fullyear -Atc "select count(*) from information_schema.tables where table_schema='public'" ;;
run)
  DBN=$2; COUNTRY=$3; SHOP=$4; NAME=$5; SEED=${6:-11}; FIRM=${7:-}; EXTRA=${8:-}
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $APIC | grep -vE '^(DATABASE_URL|NODE_ENV|PORT|HOST|SOURCE_COMMIT|RATE_LIMIT_MAX|DEV_OTP|JWT_SECRET)=' > $W/env.txt; chmod 600 $W/env.txt
  ADMIN=$(urlfor "$DBN" admin); APIU=$(urlfor "$DBN")
  docker run --rm --network $NET --env-file $W/env.txt -e NODE_ENV=development -e SHOP_CLOCK_ALLOW=1 -e SEED_MAIL_DOMAIN=test.chitbridge \
    -v $W/tools/seed:/app/tools/seed -w /app $IMG sh -c "node tools/seed/full-year.cjs --db '$ADMIN' --api-db '$APIU' --country $COUNTRY --shop $SHOP --name '$NAME' --seed $SEED ${FIRM:+--firm $FIRM} $EXTRA" > out/$SHOP.log 2>&1 || echo "exit $?"
  tail -25 out/$SHOP.log ;;
esac

#!/bin/sh
# Backup do SQLite (rode no servidor; guarde cópia fora dele)
set -e
mkdir -p backups
docker compose exec -T app node -e "const{DatabaseSync}=require('node:sqlite')" 2>/dev/null || true
docker compose cp app:/app/data/vibeconnect.db "backups/vibeconnect-$(date +%F-%H%M).db"
ls -lh backups/ | tail -3


# 📚 Bibloteka — Universal (Render/Heroku, SQLite/Postgres)

Një aplikacion i vetëm që funksionon:
- **SQLite (Lite)** në Render me Disk (pa DB të jashtme)
- **PostgreSQL** në Render/Heroku (me `DATABASE_URL`)
- Lokalisht me cilindo mod

## 🚀 Deploy i shpejtë

### Render — SQLite (rekomanduar për nisje të shpejtë)
1. Mbaje `render.yaml` (ky) në root.
2. Render → New → Web Service (nga GitHub). 
3. Deploy; Render krijon edhe Disk te `/data`. 
4. Hap URL → `/api/health`

### Render — PostgreSQL
1. Përdor `render-postgres.yaml` (riemërtoje në `render.yaml` ose zgjidhe nga paneli).
2. Deploy; Render krijon DB dhe vendos `DATABASE_URL`.
3. Krijo tabelat: `psql "<DATABASE_URL>" -f db.sql`.
4. Hap URL.

### Heroku — PostgreSQL
1. Ke **Procfile** gati.
2. `heroku create` → `heroku addons:create heroku-postgresql:essential`
3. `git push heroku main`
4. `heroku pg:psql < db.sql`
5. `heroku open`

## 📡 Env Modes
- Nëse ekziston `DATABASE_URL` ose `PGHOST`, app përdor **Postgres**.
- Përndryshe përdor **SQLite** (`DB_FILE`, default `./data/bibloteka.db`).

## 🔧 Lokalisht
```bash
npm install
# SQLite
DB_FILE=./data/bibloteka.db npm start

# ose Postgres
export PGHOST=localhost PGUSER=postgres PGPASSWORD=sekret PGDATABASE=bibloteka PGPORT=5432
psql -h $PGHOST -U $PGUSER -d $PGDATABASE -p $PGPORT -f db.sql
npm start
```

## 📁 Struktura
```
server.js
public/index.html
db.sql
render.yaml                # SQLite
render-postgres.yaml       # PostgreSQL
Procfile                   # Heroku (Postgres)
.nvmrc                     # Node 20
package.json
```

> **Shënim:** `better-sqlite3` është në `optionalDependencies`. Në Render përdoret Node 20 (në yaml) që të instalohen prebuild-et. Në Heroku rekomandohet **Postgres**.

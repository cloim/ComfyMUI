#!/bin/sh
# Runs once when the comfymui-db volume is empty. Each app gets its own login role and
# schema in the shared comfymui database; the apps create their own tables at startup.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v comfymui_password="$COMFYMUI_DB_PASSWORD" \
  -v persona_password="$PERSONA_DB_PASSWORD" <<'SQL'
CREATE ROLE comfymui LOGIN PASSWORD :'comfymui_password';
CREATE ROLE persona LOGIN PASSWORD :'persona_password';
CREATE SCHEMA comfymui AUTHORIZATION comfymui;
CREATE SCHEMA persona AUTHORIZATION persona;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON DATABASE comfymui FROM PUBLIC;
GRANT CONNECT ON DATABASE comfymui TO comfymui, persona;
ALTER ROLE comfymui SET search_path = comfymui;
ALTER ROLE persona SET search_path = persona;
SQL

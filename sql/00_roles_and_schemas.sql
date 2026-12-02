-- ADR-002: PostgreSQL 16 + TimescaleDB Schema Isolation & Role Separation
-- Run once as superuser when provisioning PostgreSQL.

CREATE SCHEMA IF NOT EXISTS app;
CREATE SCHEMA IF NOT EXISTS quant;

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'quant_rw') THEN
    CREATE ROLE quant_rw LOGIN PASSWORD 'CHANGE_ME_QUANT_RW';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'api_app_rw') THEN
    CREATE ROLE api_app_rw LOGIN PASSWORD 'CHANGE_ME_API_APP_RW';
  END IF;
END
$$;

-- Harden default PUBLIC privileges and set deterministic schema search paths
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA quant FROM PUBLIC;
ALTER ROLE api_app_rw SET search_path = app, public;
ALTER ROLE quant_rw SET search_path = quant, public;

-- Python quant-ai role: full RW on quant.*, zero access to app.*
GRANT USAGE, CREATE ON SCHEMA quant TO quant_rw;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA quant TO quant_rw;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA quant TO quant_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA quant GRANT ALL PRIVILEGES ON TABLES TO quant_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA quant GRANT ALL PRIVILEGES ON SEQUENCES TO quant_rw;
REVOKE ALL ON SCHEMA app FROM quant_rw;
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM quant_rw;

-- NestJS trading-api role: full RW on app.*, SELECT-only on quant.*
GRANT USAGE, CREATE ON SCHEMA app TO api_app_rw;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA app TO api_app_rw;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA app TO api_app_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT ALL PRIVILEGES ON TABLES TO api_app_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA app GRANT ALL PRIVILEGES ON SEQUENCES TO api_app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE api_app_rw IN SCHEMA app GRANT ALL PRIVILEGES ON TABLES TO api_app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE api_app_rw IN SCHEMA app GRANT ALL PRIVILEGES ON SEQUENCES TO api_app_rw;

GRANT USAGE ON SCHEMA quant TO api_app_rw;
GRANT SELECT ON ALL TABLES IN SCHEMA quant TO api_app_rw;
-- Ensure tables/sequences created later by superuser OR quant_rw are readable by api_app_rw
ALTER DEFAULT PRIVILEGES IN SCHEMA quant GRANT SELECT ON TABLES TO api_app_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA quant GRANT USAGE, SELECT ON SEQUENCES TO api_app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE quant_rw IN SCHEMA quant GRANT SELECT ON TABLES TO api_app_rw;
ALTER DEFAULT PRIVILEGES FOR ROLE quant_rw IN SCHEMA quant GRANT USAGE, SELECT ON SEQUENCES TO api_app_rw;

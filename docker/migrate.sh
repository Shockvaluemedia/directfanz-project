#!/bin/sh
# One-off migration task (the deploy workflow runs it before each rollout).
# It signs in as the database owner, applies the migrations, then creates or
# updates the login the site uses: rows only, no tables to create or drop.
# The owner's password is rotated by RDS; the site's own login is not, so a
# rotation can't lock a running site out.
set -eu
: "${DB_APP_PASSWORD:?DB_APP_PASSWORD is missing from the app secret}"
prisma migrate deploy
cd /app
exec node -e '
  const { PrismaClient } = require("@prisma/client");
  const prisma = new PrismaClient();
  const user = "directfanz_app";
  (async () => {
    const found = await prisma.$queryRaw`SELECT 1 FROM pg_roles WHERE rolname = ${user}`;
    // Postgres quotes the password itself, so any character is safe.
    const template = `${found.length ? "ALTER" : "CREATE"} ROLE %I LOGIN PASSWORD %L`;
    const [{ sql }] = await prisma.$queryRaw`SELECT format(${template}::text, ${user}::text, ${process.env.DB_APP_PASSWORD}::text) AS sql`;
    await prisma.$transaction([
      sql,
      `GRANT USAGE ON SCHEMA public TO ${user}`,
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${user}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${user}`,
      `REVOKE ALL ON TABLE public._prisma_migrations FROM ${user}`,
    ].map(statement => prisma.$executeRawUnsafe(statement)));
    console.log(`Database login ${user} is ready`);
  })()
    // Prisma errors can quote the statement, so print the code only.
    .catch(error => { console.error("Could not set up the app login:", error.code || error.name); process.exitCode = 1; })
    .finally(() => prisma.$disconnect());
'

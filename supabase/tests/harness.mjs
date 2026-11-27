// Test harness only (not a Supabase replica): roles, auth.uid(), storage stubs, default grants.
// Shared PGlite harness: Supabase-like stub (roles, auth, storage, default privileges) + migration replay.
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import fs from "node:fs";
import path from "node:path";

const STUB = `
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth; create schema storage; create schema extensions;
grant usage on schema public, extensions, auth, storage to anon, authenticated;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated;
create table storage.buckets (id text primary key, name text, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id),
  name text, owner uuid);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as
  $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
-- Supabase grants these by default on objects created in public.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to anon, authenticated;
`;

export async function setup(dir, { vectorInExtensions = false, log = true } = {}) {
  const db = new PGlite({ extensions: { vector, uuid_ossp, pg_trgm } });
  await db.exec(STUB);
  if (vectorInExtensions) await db.exec(`create extension vector with schema extensions`);
  await db.exec(`set search_path = "$user", public, extensions`);
  const results = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) {
    try {
      await db.exec(fs.readFileSync(path.join(dir, f), "utf8"));
      results.push([f, "OK"]);
    } catch (e) {
      results.push([f, "FAIL " + e.message]);
    }
  }
  if (log) for (const [f, r] of results) console.log(`${r.startsWith("OK") ? "OK  " : "FAIL"}  ${f}${r.startsWith("OK") ? "" : ": " + r.slice(5)}`);
  return { db, results };
}

/** Run fn as an authenticated user (RLS enforced). */
export async function asUser(db, uid, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}

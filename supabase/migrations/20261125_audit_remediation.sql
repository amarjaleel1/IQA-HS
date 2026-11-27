-- Audit remediation (see AUDIT_REMEDIATION.md). Forward-only and idempotent.
--
-- DB-03  Drop the legacy 7-parameter hybrid_search_rrf overload left behind by 20261121.
-- DB-04  Lexical retrieval matches on the GIN-indexed, generated fts column instead of
--        recomputing to_tsvector() for every row.
-- DB-05  Guard rrf_k / match_limit / search_mode against NULL and out-of-range values.
-- SEC    Revoke RPC EXECUTE from PUBLIC/anon, require chunk inserts to target a document
--        owned by the caller, and cap object size in the private documents bucket.
-- PERF   Drop the duplicate per-row auth.uid() policies and duplicate indexes from 20261121
--        (the equivalent iqa_* policies and composite indexes from 20261123 remain).

-- DB-03 -----------------------------------------------------------------------------------
drop function if exists public.hybrid_search_rrf(text, vector, integer, text, text, text, integer);

-- DB-04: make sure the generated tsvector column and its GIN index exist on every schema
-- lineage (the prototype-aligned schema in 20261123 may only have an expression index).
alter table public.document_chunks
  add column if not exists fts tsvector generated always as (to_tsvector('english', chunk_text)) stored;
create index if not exists idx_chunks_fts on public.document_chunks using gin (fts);
-- The expression index is redundant once queries use the fts column.
drop index if exists public.chunks_fts_idx;

-- DB-04 / DB-05 ---------------------------------------------------------------------------
create or replace function public.hybrid_search_rrf(
  query_text text,
  query_embedding vector(384),
  match_limit integer default 10,
  filter_kind text default null,
  filter_language text default null,
  filter_symbol text default null,
  rrf_k integer default 60,
  search_mode text default 'hybrid'
)
returns table (
  chunk_id text, document_id text, file_name text, storage_path text, file_type text,
  source_kind text, chunk_text text, page_number integer, line_start integer, line_end integer,
  symbol_name text, symbol_kind text, language text, identifiers text[],
  lexical_rank bigint, vector_rank bigint, rrf_score double precision
)
language sql stable security invoker
set search_path = public, extensions
as $function$
with params as (
  select
    greatest(1, coalesce(rrf_k, 60)) as k,
    greatest(1, least(coalesce(match_limit, 10), 100)) as lim,
    coalesce(nullif(lower(trim(search_mode)), ''), 'hybrid') as mode,
    websearch_to_tsquery('english', coalesce(query_text, '')) as tsq,
    lower(filter_language) as lang,
    lower(filter_symbol) as sym
),
lexical_candidates as (
  select c.id, row_number() over (order by ts_rank_cd(c.fts, p.tsq) desc, c.id) as rank
  from public.document_chunks c, params p
  where p.mode <> 'semantic'
    and nullif(trim(query_text), '') is not null
    and c.fts @@ p.tsq
    and (filter_kind is null or c.source_kind = filter_kind)
    and (p.lang is null or c.language = p.lang)
    and (p.sym is null or c.symbol_kind = p.sym)
  order by rank limit 60
),
vector_candidates as (
  select c.id, row_number() over (order by c.embedding <=> query_embedding, c.id) as rank
  from public.document_chunks c, params p
  where p.mode <> 'lexical' and query_embedding is not null and c.embedding is not null
    and (filter_kind is null or c.source_kind = filter_kind)
    and (p.lang is null or c.language = p.lang)
    and (p.sym is null or c.symbol_kind = p.sym)
  order by c.embedding <=> query_embedding limit 60
),
candidate_ids as (
  select id from lexical_candidates union select id from vector_candidates
),
fused as (
  select ids.id, l.rank as lexical_rank, v.rank as vector_rank,
    coalesce(1.0 / (p.k + l.rank), 0.0) + coalesce(1.0 / (p.k + v.rank), 0.0) as rrf_score
  from candidate_ids ids
  cross join params p
  left join lexical_candidates l on l.id = ids.id
  left join vector_candidates v on v.id = ids.id
)
select c.id::text, c.document_id::text, d.file_name, d.storage_path, d.file_type, c.source_kind,
  c.chunk_text, c.page_number, c.line_start, c.line_end, c.symbol_name, c.symbol_kind,
  c.language, c.identifiers, f.lexical_rank, f.vector_rank, f.rrf_score::double precision
from fused f
join public.document_chunks c on c.id = f.id
join public.documents d on d.id = c.document_id
order by f.rrf_score desc, least(coalesce(f.lexical_rank, 2147483647), coalesce(f.vector_rank, 2147483647)), c.id
limit (select lim from params);
$function$;

-- SEC: only signed-in (including anonymous-session) users may call the RPC.
revoke all on function public.hybrid_search_rrf(text, vector, integer, text, text, text, integer, text) from public, anon;
grant execute on function public.hybrid_search_rrf(text, vector, integer, text, text, text, integer, text) to authenticated;

-- SEC: a chunk may only be attached to a document the caller owns.
drop policy if exists "iqa_chunks_insert_own" on public.document_chunks;
create policy "iqa_chunks_insert_own" on public.document_chunks for insert to authenticated
with check (
  (select auth.uid()) = user_id
  and exists (
    select 1 from public.documents d
    where d.id = document_id and d.user_id = (select auth.uid())
  )
);

-- SEC: server-side size cap matching the client-side MAX_UPLOAD_BYTES (20 MB).
update storage.buckets set file_size_limit = 20 * 1024 * 1024, public = false where id = 'documents';

-- PERF: legacy duplicate policies (per-row auth.uid(), not scoped to a role).
drop policy if exists "Users can view their own documents" on public.documents;
drop policy if exists "Users can insert their own documents" on public.documents;
drop policy if exists "Users can update their own documents" on public.documents;
drop policy if exists "Users can delete their own documents" on public.documents;
drop policy if exists "Users can view their own document chunks" on public.document_chunks;
drop policy if exists "Users can insert their own document chunks" on public.document_chunks;
drop policy if exists "Users can delete their own document chunks" on public.document_chunks;
drop policy if exists "Users can view their own search history" on public.search_history;
drop policy if exists "Users can insert their own search history" on public.search_history;
drop policy if exists "Users can delete their own search history" on public.search_history;
drop policy if exists "Users can upload their own files to documents bucket" on storage.objects;
drop policy if exists "Users can read their own files in documents bucket" on storage.objects;
drop policy if exists "Users can delete their own files in documents bucket" on storage.objects;

-- PERF: indexes fully covered by the composite indexes created in 20261123.
drop index if exists public.idx_documents_user_id;     -- covered by documents_user_created_idx
drop index if exists public.idx_chunks_user_id;        -- covered by chunks_user_document_idx
drop index if exists public.idx_history_user_created;  -- identical to search_history_user_created_idx

-- PERF: aggregate usage analytics in the database instead of downloading every documents and
-- search_history row to the browser. SECURITY INVOKER: RLS limits it to the caller's rows.
create or replace function public.get_usage_analytics()
returns jsonb
language sql stable security invoker
set search_path = public
as $function$
  select jsonb_build_object(
    'total_documents', (select count(*) from public.documents where content_kind = 'document'),
    'total_code_files', (select count(*) from public.documents where content_kind = 'code'),
    'total_chunks', (select count(*) from public.document_chunks),
    'total_searches', (select count(*) from public.search_history),
    'avg_latency_ms', (select coalesce(avg(latency_ms), 0) from public.search_history),
    'mode_breakdown', (
      select coalesce(jsonb_object_agg(mode, n), '{}'::jsonb)
      from (
        select coalesce(mode, 'hybrid') as mode, count(*) as n
        from public.search_history group by 1
      ) modes
    )
  );
$function$;

revoke all on function public.get_usage_analytics() from public, anon;
grant execute on function public.get_usage_analytics() to authenticated;

-- Search v2: server-side file-type filter, offset pagination, total hit count and per-result
-- ranking instrumentation (raw lexical score and cosine similarity) for explainability.
-- Arguments are produced by the query compiler's code generator
-- (frontend/src/lib/compiler/codegen.ts). Forward-only and idempotent.

-- Duplicate / changed-document detection for the library.
alter table public.documents add column if not exists content_hash text;
create index if not exists documents_user_hash_idx on public.documents(user_id, content_hash);

-- Filtering by file type joins documents; index the join key used by the filter.
create index if not exists documents_user_type_idx on public.documents(user_id, file_type);

drop function if exists public.hybrid_search_rrf(text, vector, integer, text, text, text, integer, text);

create or replace function public.hybrid_search_rrf(
  query_text text,
  query_embedding vector(384),
  match_limit integer default 10,
  filter_kind text default null,
  filter_language text default null,
  filter_symbol text default null,
  rrf_k integer default 60,
  search_mode text default 'hybrid',
  match_offset integer default 0,
  filter_type text default null
)
returns table (
  chunk_id text, document_id text, file_name text, storage_path text, file_type text,
  source_kind text, chunk_text text, page_number integer, line_start integer, line_end integer,
  symbol_name text, symbol_kind text, language text, identifiers text[],
  lexical_rank bigint, vector_rank bigint, rrf_score double precision,
  lexical_score double precision, vector_similarity double precision,
  candidate_count bigint
)
language sql stable security invoker
set search_path = public, extensions
as $function$
with params as (
  select
    greatest(1, coalesce(rrf_k, 60)) as k,
    greatest(1, least(coalesce(match_limit, 10), 100)) as lim,
    greatest(0, least(coalesce(match_offset, 0), 1000)) as off,
    coalesce(nullif(lower(trim(search_mode)), ''), 'hybrid') as mode,
    websearch_to_tsquery('english', coalesce(query_text, '')) as tsq,
    lower(filter_language) as lang,
    lower(filter_symbol) as sym,
    upper(filter_type) as ftype
),
-- Candidate pool per retriever. 200 keeps pagination meaningful up to page 10 of 20.
filtered as (
  select c.id, c.fts, c.embedding
  from public.document_chunks c
  join public.documents d on d.id = c.document_id, params p
  where (filter_kind is null or c.source_kind = filter_kind)
    and (p.lang is null or c.language = p.lang)
    and (p.sym is null or c.symbol_kind = p.sym)
    and (p.ftype is null or d.file_type = p.ftype)
),
lexical_candidates as (
  select f.id, ts_rank_cd(f.fts, p.tsq) as score,
    row_number() over (order by ts_rank_cd(f.fts, p.tsq) desc, f.id) as rank
  from filtered f, params p
  where p.mode <> 'semantic'
    and nullif(trim(query_text), '') is not null
    and f.fts @@ p.tsq
  order by rank limit 200
),
vector_candidates as (
  select f.id, 1 - (f.embedding <=> query_embedding) as similarity,
    row_number() over (order by f.embedding <=> query_embedding, f.id) as rank
  from filtered f, params p
  where p.mode <> 'lexical' and query_embedding is not null and f.embedding is not null
  order by f.embedding <=> query_embedding limit 200
),
candidate_ids as (
  select id from lexical_candidates union select id from vector_candidates
),
fused as (
  select ids.id, l.rank as lexical_rank, v.rank as vector_rank,
    l.score as lexical_score, v.similarity as vector_similarity,
    coalesce(1.0 / (p.k + l.rank), 0.0) + coalesce(1.0 / (p.k + v.rank), 0.0) as rrf_score
  from candidate_ids ids
  cross join params p
  left join lexical_candidates l on l.id = ids.id
  left join vector_candidates v on v.id = ids.id
),
counted as (
  select f.*, count(*) over () as candidate_count from fused f
)
select c.id::text, c.document_id::text, d.file_name, d.storage_path, d.file_type, c.source_kind,
  c.chunk_text, c.page_number, c.line_start, c.line_end, c.symbol_name, c.symbol_kind,
  c.language, c.identifiers, f.lexical_rank, f.vector_rank, f.rrf_score::double precision,
  f.lexical_score::double precision, f.vector_similarity::double precision, f.candidate_count
from counted f
join public.document_chunks c on c.id = f.id
join public.documents d on d.id = c.document_id
order by f.rrf_score desc,
  least(coalesce(f.lexical_rank, 2147483647), coalesce(f.vector_rank, 2147483647)), c.id
limit (select lim from params) offset (select off from params);
$function$;

revoke all on function public.hybrid_search_rrf(text, vector, integer, text, text, text, integer, text, integer, text) from public, anon;
grant execute on function public.hybrid_search_rrf(text, vector, integer, text, text, text, integer, text, integer, text) to authenticated;

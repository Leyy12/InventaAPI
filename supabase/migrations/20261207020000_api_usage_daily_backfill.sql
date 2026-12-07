-- Analytics history from before usage counting started (services/usage-metrics.js went
-- live on 2026-12-07). Rebuilds api_usage_daily from the request log api_telemetry:
-- one row per API key per UTC day, in the same shape usage-metrics.js writes
-- (total, by status class, status code, endpoint and hour). Only adds days that have
-- no counts yet, so running it again changes nothing. Rows carry source = 'api_telemetry'.
with log as (
  select data->>'userId' as user_id, data->>'apiKeyId' as key_id, data->>'keyName' as key_name,
    coalesce(data->'timestamp'->>'__ts', data->>'timestamp', created_at::text)::timestamptz at time zone 'UTC' as at,
    coalesce(nullif(data->>'statusCode', '')::int, 0) as code,
    coalesce(nullif(substring(split_part(coalesce(data->>'endpoint', ''), '?', 1) from '([a-z][a-z0-9-]{0,39})/*$'), ''), 'other') as endpoint
  from public.api_telemetry
  where data->>'userId' is not null and data->>'apiKeyId' is not null),
rows as (
  select user_id, key_id, to_char(at, 'YYYY-MM-DD') as day, key_name, to_char(at, 'HH24') as hour, code, endpoint,
    case when code >= 500 then '5xx' when code >= 400 then '4xx' when code >= 300 then '3xx' else '2xx' end as cls
  from log),
counts as (
  select key_id, day, min(user_id) as user_id, max(key_name) as key_name, count(*) as total from rows group by key_id, day),
by_class as (select key_id, day, jsonb_object_agg(cls, n) m from (select key_id, day, cls, count(*) n from rows group by 1, 2, 3) x group by 1, 2),
by_code as (select key_id, day, jsonb_object_agg(code::text, n) m from (select key_id, day, code, count(*) n from rows group by 1, 2, 3) x group by 1, 2),
by_endpoint as (select key_id, day, jsonb_object_agg(endpoint, n) m from (select key_id, day, endpoint, count(*) n from rows group by 1, 2, 3) x group by 1, 2),
by_hour as (select key_id, day, jsonb_object_agg(hour, n) m from (select key_id, day, hour, count(*) n from rows group by 1, 2, 3) x group by 1, 2),
refused as (select key_id, day, jsonb_object_agg(hour, n) m from (select key_id, day, hour, count(*) n from rows where code in (401, 403, 429) group by 1, 2, 3) x group by 1, 2)
insert into public.api_usage_daily (id, data)
select c.key_id || '_' || c.day, jsonb_build_object(
  'userId', c.user_id, 'keyId', c.key_id, 'keyName', c.key_name, 'day', c.day, 'total', c.total,
  'status', s.m, 'codes', k.m, 'endpoints', e.m, 'hours', h.m, 'refusedHours', coalesce(r.m, '{}'::jsonb),
  'updatedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'source', 'api_telemetry')
from counts c
join by_class s using (key_id, day) join by_code k using (key_id, day)
join by_endpoint e using (key_id, day) join by_hour h using (key_id, day)
left join refused r using (key_id, day)
on conflict (id) do nothing;

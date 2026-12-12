select
    e.loaded_at,
    e.payload:customer_id::number   as customer_id,
    e.payload:event.name::string    as event_name,
    f.value:sku::string             as sku
from {{ source('raw', 'web_events') }} e,
     lateral flatten(input => e.payload:items) f

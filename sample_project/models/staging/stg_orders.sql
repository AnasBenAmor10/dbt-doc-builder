select
    id                       as order_id,
    customer_id,
    status                   as order_status,
    created_at::timestamp    as ordered_at,
    cast(created_at as date) as order_date
from {{ source('raw', 'orders') }}

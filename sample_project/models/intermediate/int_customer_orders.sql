select
    o.customer_id,
    o.order_id,
    o.order_date,
    row_number() over (partition by o.customer_id order by o.ordered_at) as order_rank,
    min(o.order_date) over (partition by o.customer_id)                  as first_order_date
from {{ ref('stg_orders') }} o

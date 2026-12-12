select customer_id, 'order' as activity_type, order_date as activity_date
from {{ ref('fct_orders') }}
union all
select customer_id, 'web' as activity_type, loaded_at::date as activity_date
from {{ ref('stg_web_events') }}

with items as (
    select order_id, product_id, quantity
    from {{ ref('stg_order_items') }}
),

products as (
    select product_id, unit_price
    from {{ ref('stg_products') }}
),

lines as (
    select
        i.order_id,
        i.quantity * p.unit_price as line_amount,
        i.quantity
    from items i
    inner join products p on i.product_id = p.product_id
)

select
    order_id,
    sum(line_amount) as items_amount,
    sum(quantity)    as items_count
from lines
group by order_id

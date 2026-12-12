{{ config(materialized='table', unique_key='customer_id') }}

with customers as (
    select * from {{ ref('stg_customers') }}
),

orders as (
    select
        customer_id,
        count(*)             as lifetime_orders,
        max(order_date)      as last_order_date,
        min(first_order_date) as first_order_date
    from {{ ref('int_customer_orders') }}
    group by customer_id
),

countries as (
    select code, country_name from {{ ref('country_codes') }}
)

select
    c.*,
    co.country_name,
    o.lifetime_orders,
    o.first_order_date,
    o.last_order_date,
    case when o.lifetime_orders > 5 then 'loyal' else 'standard' end as customer_segment
from customers c
left join orders o      on c.customer_id = o.customer_id
left join countries co  on c.country_code = co.code

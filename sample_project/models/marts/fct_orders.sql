{% set payment_methods = ['card', 'paypal', 'transfer'] %}

with orders as (
    select * from {{ ref('stg_orders') }}
),

payments as (
    select
        order_id,
        {% for method in payment_methods %}
        sum(case when payment_method = '{{ method }}' then amount else 0 end) as {{ method }}_amount,
        {% endfor %}
        sum(amount) as total_paid
    from {{ ref('stg_payments') }}
    group by order_id
),

totals as (
    select * from {{ ref('int_order_totals') }}
)

select
    {{ dbt_utils.generate_surrogate_key(['o.order_id', 'o.customer_id']) }} as order_key,
    o.order_id,
    o.customer_id,
    o.order_status,
    o.order_date,
    t.items_amount,
    t.items_count,
    p.total_paid,
    t.items_amount - p.total_paid as balance_due
from orders o
left join totals t   on o.order_id = t.order_id
left join payments p on o.order_id = p.order_id

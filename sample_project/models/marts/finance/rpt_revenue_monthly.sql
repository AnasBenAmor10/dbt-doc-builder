select
    date_trunc('month', f.order_date)  as revenue_month,
    d.country_name,
    d.customer_segment,
    count(distinct f.order_id)         as orders,
    sum(f.total_paid)                  as revenue
from {{ ref('fct_orders') }} f
join {{ ref('dim_customers') }} d on f.customer_id = d.customer_id
group by 1, 2, 3

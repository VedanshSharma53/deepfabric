# Entity-relationship diagram

Generated from `api/prisma/schema.prisma`. Renders on GitHub.

```mermaid
erDiagram
    skus ||--o{ inventory_balances : "sku_id"
    locations ||--o{ inventory_balances : "location_id"
    skus ||--o{ inventory_movements : "sku_id"
    locations ||--o{ inventory_movements : "location_id"
    receipts |o--o{ inventory_movements : "receipt_id"
    orders |o--o{ inventory_movements : "order_id"
    users ||--o{ inventory_movements : "user_id"
    skus ||--o{ receipts : "sku_id"
    locations ||--o{ receipts : "location_id"
    orders |o--o{ orders : "parent_order_id"
    orders ||--o{ order_lines : "order_id"
    skus ||--o{ order_lines : "sku_id"
    locations |o--o{ order_lines : "preferred_location_id"
    locations |o--o{ order_lines : "planned_location_id"
    order_lines ||--o{ allocations : "order_line_id"
    skus ||--o{ allocations : "sku_id"
    locations ||--o{ allocations : "location_id"
    receipts |o--o{ allocations : "receipt_id"
    order_lines ||--o{ exceptions : "order_line_id"
    users ||--o{ audit_log : "user_id"
    ai_interactions |o--o{ audit_log : "ai_interaction_id"
    users ||--o{ ai_interactions : "user_id"
    orders ||--o{ returns : "order_id"
    order_lines ||--o{ returns : "order_line_id"
    returns |o--o{ inventory_movements : "return_id"
    users ||--o{ returns : "user_id"
    users {
        int id PK
        varchar name
        enum role
    }
    skus {
        int id PK
        varchar sku_code UK
        varchar name
        varchar uom
        int_unsigned lead_time_days
    }
    locations {
        int id PK
        varchar code UK
        varchar name
    }
    inventory_balances {
        int sku_id PK, FK
        int location_id PK, FK
        int_unsigned on_hand
        int version
    }
    inventory_movements {
        int id PK
        int sku_id FK
        int location_id FK
        enum type
        int delta
        varchar reason
        int receipt_id FK
        int order_id FK
        int return_id FK
        int user_id FK
        datetime created_at
    }
    receipts {
        int id PK
        varchar receipt_code UK
        int sku_id FK
        int location_id FK
        int_unsigned qty
        date expected_arrival_date
        date original_arrival_date
        enum status
        int version
    }
    orders {
        int id PK
        varchar order_number UK
        varchar customer_name
        enum priority
        enum status
        date requested_ship_date
        int parent_order_id FK
        int version
        datetime created_at
    }
    order_lines {
        int id PK
        int order_id FK
        int line_no
        int sku_id FK
        int_unsigned qty
        int preferred_location_id FK
        int planned_location_id FK
        int_unsigned backordered_qty
        date promised_date
        varchar promise_reason
        date promised_date_override
        varchar override_reason
    }
    allocations {
        int id PK
        int order_line_id FK
        int sku_id FK
        int location_id FK
        int receipt_id FK
        int_unsigned qty
    }
    exceptions {
        int id PK
        int order_line_id FK
        enum type
        enum status
        json details
        varchar note
        datetime opened_at
        datetime resolved_at
    }
    audit_log {
        int id PK
        int user_id FK
        varchar action
        varchar entity_type
        int entity_id
        json before
        json after
        varchar reason
        int ai_interaction_id FK
        datetime created_at
    }
    ai_interactions {
        int id PK
        enum feature
        int user_id FK
        json input
        varchar prompt_version
        enum provider
        json output
        enum status
        text error
        datetime created_at
    }
    returns {
        int id PK
        varchar return_code UK
        int order_id FK
        int order_line_id FK
        int sku_id FK
        int location_id FK
        int qty
        enum condition
        enum reason
        varchar note
        int user_id FK
        datetime created_at
    }
```

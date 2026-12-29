import { sql } from "drizzle-orm";
import type { AppDb } from "./client.ts";
import { getDb, getDataDir } from "./client.ts";

/**
 * Versioned migrations (B3).
 *
 * `0001_baseline` is the historical idempotent DDL below: it is safe on an
 * empty database and on any database created by earlier builds, which had no
 * version table. Every later change is a new entry appended to MIGRATIONS and
 * runs once, inside a transaction, recorded in `schema_migrations`.
 * Never edit or reorder an applied entry; add a new one instead.
 * tests/server/schemaDrift.test.ts checks that the migrated database has every
 * table and column declared in schema.ts.
 */
export type Migration = {
  id: string;
  description: string;
  /** Baseline is idempotent and contains statements that may fail softly. */
  transactional: boolean;
  up: (db: AppDb) => Promise<void>;
};

export const MIGRATIONS: Migration[] = [
  {
    id: "0001_baseline",
    description: "Schema as of cursor/detail-manual-tracking-197a (idempotent)",
    transactional: false,
    up: applyBaselineSchema,
  },
  {
    id: "0002_mail_checkpoints",
    description: "IMAP UID checkpoint per mailbox for incremental mail sync",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS mail_checkpoints (
          mailbox_key text PRIMARY KEY,
          uid_validity text NOT NULL,
          last_uid bigint NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    },
  },
  {
    id: "0003_list_indexes",
    description: "Indexes for the order list: items by order, links by package",
    transactional: true,
    up: async (db) => {
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS order_items_order_idx ON order_items (order_id)`,
      );
      await db.execute(
        sql`CREATE INDEX IF NOT EXISTS order_packages_package_idx ON order_packages (package_id)`,
      );
    },
  },
  {
    id: "0004_order_remark",
    description: "orders.remark: the user's own note, separate from notes (product titles from mail)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS remark text`);
    },
  },
  {
    id: "0005_fx_rates",
    description: "fx_rates: one USD-based rate snapshot per day, for CNY conversion of order amounts",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS fx_rates (
          day date PRIMARY KEY,
          source text NOT NULL,
          rates jsonb NOT NULL,
          fetched_at timestamptz NOT NULL,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    },
  },
  {
    id: "0006_board_members",
    description: "board_members: team members with their own name and password (设置 → 成员)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS board_members (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name text NOT NULL,
          name_key text NOT NULL,
          password_hash text NOT NULL,
          role text NOT NULL DEFAULT 'member',
          disabled boolean NOT NULL DEFAULT false,
          password_changed_at timestamptz NOT NULL DEFAULT now(),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(
        sql`CREATE UNIQUE INDEX IF NOT EXISTS board_members_name_key_idx ON board_members (name_key)`,
      );
    },
  },
  {
    id: "0007_order_list_changes",
    description:
      "order_list_changes: triggers note which orders changed, so the board list is patched instead of rebuilt (v2.1.0)",
    transactional: true,
    up: applyOrderListChangeTriggers,
  },
  {
    id: "0008_task_links",
    description: "task_links: documents linked to a 待办 (Google 云端硬盘 / links), shown in 日历 and attached to Google 日历 events (v2.8.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS task_links (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          url text NOT NULL,
          file_id text,
          title text NOT NULL,
          mime_type text,
          modified_at timestamptz,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS task_links_task_idx ON task_links (task_id)`);
    },
  },
  {
    id: "0009_package_forwarding",
    description: "package_forwarding: manual 转运商 / 仓库 for a package (我的转运, v2.9.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS package_forwarding (
          package_id uuid PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE,
          forwarder text NOT NULL,
          warehouse text,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    },
  },
  {
    id: "0010_media_images",
    description: "media_images: 商品图 / 入库实拍 / 签收照片 (v2.13.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS media_images (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          order_item_id uuid REFERENCES order_items(id) ON DELETE CASCADE,
          package_id uuid REFERENCES packages(id) ON DELETE CASCADE,
          kind text NOT NULL,
          is_main boolean NOT NULL DEFAULT false,
          file_name text,
          mime_type text NOT NULL,
          width integer,
          height integer,
          byte_size integer NOT NULL,
          data bytea NOT NULL,
          thumb bytea,
          source text NOT NULL DEFAULT 'upload',
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS media_images_order_idx ON media_images (order_id)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS media_images_package_idx ON media_images (package_id)`);
    },
  },
  {
    id: "0011_order_points",
    description: "orders: 积分（使用 / 获得 / 到账状态）和抵扣前应付 (v2.17.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_used integer`);
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_earned integer`);
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS points_status text`);
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS pre_discount_amount numeric(18, 4)`);
    },
  },
  {
    id: "0012_forwarding_warehouses",
    description: "forwarding_warehouses: 服务商仓 / 自定义转运仓 (v2.18.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS forwarding_warehouses (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          code text NOT NULL,
          name text NOT NULL,
          forwarder text,
          country text NOT NULL,
          city text NOT NULL,
          address text NOT NULL,
          recipient text NOT NULL,
          phone text NOT NULL,
          free_days integer NOT NULL DEFAULT 0,
          overdue_fee numeric(12, 2) NOT NULL DEFAULT 0,
          overdue_currency text NOT NULL DEFAULT 'CNY',
          note_template text,
          active boolean NOT NULL DEFAULT true,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS forwarding_warehouses_code_idx ON forwarding_warehouses (code)`);
    },
  },
  {
    id: "0013_orders_system_eta",
    description: "orders.system_eta: 手动设定预计送达后仍记下系统给的日期 (v2.19.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS system_eta date`);
      // 没被手动锁定的预计送达就是系统给的；已锁定的以前没留系统值，只能空着。
      await db.execute(sql`
        UPDATE orders SET system_eta = expected_delivery_date
        WHERE system_eta IS NULL AND expected_delivery_date IS NOT NULL
          AND coalesce(field_locks -> 'expectedDeliveryDate' ->> 'locked', 'false') <> 'true'
      `);
    },
  },
  {
    id: "0014_custom_places",
    description: "custom_places: 运输地图自定义地名 (v2.23.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS custom_places (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          alias text NOT NULL,
          place_key text,
          label text,
          lat double precision,
          lon double precision,
          country text,
          ignored boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS custom_places_alias_idx ON custom_places (alias)`);
    },
  },
  {
    id: "0015_product_presets",
    description: "product_presets: 添加包裹 · 常用商品 (v2.28.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS product_presets (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name_key text NOT NULL,
          name text NOT NULL,
          platform text,
          forwarder text,
          warehouse text,
          last_used_at timestamptz NOT NULL DEFAULT now(),
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS product_presets_name_key_idx ON product_presets (name_key)`);
    },
  },
  {
    id: "0016_deleted_shipments",
    description: "deleted_shipments: 删除运单 · 最近删除 30 天 (v2.31.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS deleted_shipments (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          order_id uuid NOT NULL,
          package_id uuid,
          title text NOT NULL,
          tracking_no text,
          platform text,
          stage_before text,
          order_deleted boolean NOT NULL DEFAULT false,
          keep_bill boolean NOT NULL DEFAULT true,
          bill jsonb,
          payload jsonb,
          state text NOT NULL DEFAULT 'trash',
          deleted_by text,
          deleted_at timestamptz NOT NULL DEFAULT now(),
          purge_at timestamptz NOT NULL
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS deleted_shipments_state_idx ON deleted_shipments (state, deleted_at)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS deleted_shipments_order_idx ON deleted_shipments (order_id)`);
    },
  },
  {
    id: "0017_package_inbound",
    description: "package_inbound: 入仓重量 / 入仓时间，合箱预览用 (v2.35.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS package_inbound (
          package_id uuid PRIMARY KEY REFERENCES packages(id) ON DELETE CASCADE,
          weight_kg numeric(9, 3),
          inbound_at timestamptz,
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    },
  },
  {
    id: "0018_tags",
    description: "tags / order_tags: 标签与分类 (v2.37.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS tags (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          name text NOT NULL,
          name_key text NOT NULL,
          color text NOT NULL DEFAULT 'slate',
          sort_order integer NOT NULL DEFAULT 0,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS tags_name_key_uq ON tags (name_key)`);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS order_tags (
          order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
          tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (order_id, tag_id)
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS order_tags_tag_idx ON order_tags (tag_id)`);
      // 打 / 去标签（含删标签时的级联删除）要让列表里那一单的 tagIds 跟着变：
      // 和 order_items / order_packages 用同一个记录函数（迁移 0007 建的）。
      await db.execute(sql`DROP TRIGGER IF EXISTS order_tags_order_list ON order_tags`);
      await db.execute(
        sql`CREATE TRIGGER order_tags_order_list AFTER INSERT OR UPDATE OR DELETE ON order_tags FOR EACH ROW EXECUTE FUNCTION order_list_note_child()`,
      );
    },
  },
  {
    id: "0019_shipping_tags",
    description: "tags.preset/icon/keywords/auto_tag, order_tags.source: 转运标签与自动识别 (v2.44.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE tags ADD COLUMN IF NOT EXISTS preset text`);
      await db.execute(sql`ALTER TABLE tags ADD COLUMN IF NOT EXISTS icon text`);
      await db.execute(sql`ALTER TABLE tags ADD COLUMN IF NOT EXISTS keywords text[] NOT NULL DEFAULT '{}'`);
      await db.execute(sql`ALTER TABLE tags ADD COLUMN IF NOT EXISTS auto_tag boolean NOT NULL DEFAULT false`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS tags_preset_uq ON tags (preset)`);
      await db.execute(sql`ALTER TABLE order_tags ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual'`);
    },
  },
  {
    id: "0020_categories",
    description: "categories / order_categories: 货物分类两级树 (v2.47.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS categories (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          parent_id uuid REFERENCES categories(id) ON DELETE RESTRICT,
          name text NOT NULL,
          name_key text NOT NULL,
          color text NOT NULL DEFAULT 'slate',
          sort_order integer NOT NULL DEFAULT 0,
          keywords text[] NOT NULL DEFAULT '{}',
          auto_classify boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      // 同一层里不重名（一级之间、同一个一级下面的二级之间）
      await db.execute(
        sql`CREATE UNIQUE INDEX IF NOT EXISTS categories_name_uq ON categories (coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), name_key)`,
      );
      await db.execute(sql`CREATE INDEX IF NOT EXISTS categories_parent_idx ON categories (parent_id)`);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS order_categories (
          order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
          category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
          source text NOT NULL DEFAULT 'manual',
          updated_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS order_categories_category_idx ON order_categories (category_id)`);
      // 归类 / 改分类要让列表里那一单的 categoryId 跟着变（同 order_tags）
      await db.execute(sql`DROP TRIGGER IF EXISTS order_categories_order_list ON order_categories`);
      await db.execute(
        sql`CREATE TRIGGER order_categories_order_list AFTER INSERT OR UPDATE OR DELETE ON order_categories FOR EACH ROW EXECUTE FUNCTION order_list_note_child()`,
      );
    },
  },
  {
    id: "0021_warehouse_rate",
    description: "forwarding_warehouses.rate: 合箱运费计费规则（首重 / 续重 / 合箱服务费）(v2.50.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE forwarding_warehouses ADD COLUMN IF NOT EXISTS rate jsonb`);
    },
  },
  {
    id: "0022_ai_calls",
    description: "ai_calls: AI 操作日志（每次调用的摘要、模型、用量、费用；不存对话原文）(v2.53.0)",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS ai_calls (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          at timestamptz NOT NULL DEFAULT now(),
          source text NOT NULL,
          feature text,
          kind text NOT NULL DEFAULT 'read',
          summary text NOT NULL,
          object_ref text,
          object_label text,
          model text,
          fallback_from text,
          status text NOT NULL,
          error text,
          input_tokens integer NOT NULL DEFAULT 0,
          output_tokens integer NOT NULL DEFAULT 0,
          cost_cny double precision NOT NULL DEFAULT 0,
          priced boolean NOT NULL DEFAULT true,
          duration_ms integer NOT NULL DEFAULT 0,
          actor text,
          before_text text,
          after_text text,
          undo jsonb,
          undone_at timestamptz
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS ai_calls_at_idx ON ai_calls (at)`);
    },
  },
  {
    id: "0023_ai_explanations",
    description: "ai_explanations: 运单 AI 解读，每个包裹存最近一次（v2.54.0）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS ai_explanations (
          package_id uuid PRIMARY KEY,
          model text NOT NULL,
          fallback_from text,
          fallback_reason text,
          event_count integer NOT NULL DEFAULT 0,
          last_event_at timestamptz,
          content jsonb NOT NULL,
          log_id uuid,
          task_state text,
          task_id uuid,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
    },
  },
  {
    id: "0024_ai_calls_feedback",
    description: "ai_calls.feedback: AI 回答下面的「有用 / 没用」（v2.56.0）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE ai_calls ADD COLUMN IF NOT EXISTS feedback text`);
    },
  },
  {
    id: "0025_mail_sender_site_source",
    description: "source_records.sender / link_hosts、orders.site_source: 亚马逊四站识别（v3）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE source_records ADD COLUMN IF NOT EXISTS sender text`);
      await db.execute(sql`ALTER TABLE source_records ADD COLUMN IF NOT EXISTS link_hosts text`);
      await db.execute(sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS site_source text`);
    },
  },
  {
    id: "0026_package_route",
    description: "packages.route: 手动选的直邮 / 转运，NULL = 自动判断（v3）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE packages ADD COLUMN IF NOT EXISTS route text`);
    },
  },
  {
    id: "0027_consolidation_costs",
    description: "合箱填单号（consolidations.carrier / tracking_no / note、package_legs.consolidation_id）和费用表 cost_entries（v3）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE consolidations ADD COLUMN IF NOT EXISTS carrier text`);
      await db.execute(sql`ALTER TABLE consolidations ADD COLUMN IF NOT EXISTS tracking_no text`);
      await db.execute(sql`ALTER TABLE consolidations ADD COLUMN IF NOT EXISTS note text`);
      await db.execute(sql`ALTER TABLE package_legs ADD COLUMN IF NOT EXISTS consolidation_id uuid`);
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS cost_entries (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          kind text NOT NULL,
          scope_type text NOT NULL,
          scope_id uuid NOT NULL,
          amount numeric(18,4) NOT NULL,
          currency text NOT NULL,
          paid_at timestamptz NOT NULL,
          fx_rate numeric(18,8),
          note text,
          created_by text,
          created_at timestamptz NOT NULL DEFAULT now()
        )
      `);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS cost_entries_scope_idx ON cost_entries (scope_type, scope_id)`);
    },
  },
  {
    id: "0028_stock",
    description: "进销存：库存单位、上架、卖出、渠道、品牌、市场价、AI 小结；待办分类、分类压货天数、帮手（v3.1）。只建表，件在第一次对账时生成",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE tasks ADD COLUMN IF NOT EXISTS kind text`);
      await db.execute(sql`ALTER TABLE categories ADD COLUMN IF NOT EXISTS unsold_days integer`);
      await db.execute(sql`ALTER TABLE board_members ADD COLUMN IF NOT EXISTS helper_active boolean NOT NULL DEFAULT false`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS stock_settings (id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1), started_at timestamptz NOT NULL DEFAULT now(), realize_days integer NOT NULL DEFAULT 10, unsold_days integer NOT NULL DEFAULT 30, updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`INSERT INTO stock_settings (id) VALUES (1) ON CONFLICT DO NOTHING`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS brands (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, name_key text NOT NULL, aliases text[] NOT NULL DEFAULT '{}', unsold_days integer, created_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS brands_name_key_uidx ON brands (name_key)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS sales_channels (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, name_key text NOT NULL, default_fee_rate numeric(6,3), has_sku_field boolean NOT NULL DEFAULT true, import_mapping jsonb NOT NULL DEFAULT '{}'::jsonb, sort integer NOT NULL DEFAULT 0, disabled boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS sales_channels_name_key_uidx ON sales_channels (name_key)`);
      await db.execute(sql`INSERT INTO sales_channels (name, name_key, has_sku_field, sort) VALUES ('闲鱼', '闲鱼', false, 1), ('淘宝', '淘宝', true, 2), ('京东', '京东', true, 3) ON CONFLICT DO NOTHING`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS listings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sku_code text NOT NULL, title text NOT NULL, title_key text NOT NULL, list_price numeric(18,2), channel_ids uuid[] NOT NULL DEFAULT '{}', listed_at timestamptz NOT NULL DEFAULT now(), created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS listings_sku_code_uidx ON listings (sku_code)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS listings_title_key_idx ON listings (title_key)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS stock_units (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE, seq integer NOT NULL, package_id uuid REFERENCES packages(id) ON DELETE SET NULL, place text NOT NULL DEFAULT 'transit', sale_state text NOT NULL DEFAULT 'unlisted', needs_check boolean NOT NULL DEFAULT false, checked_at timestamptz, item_cost_cny numeric(18,2), fees_cny numeric(18,2) NOT NULL DEFAULT 0, cost_cny numeric(18,2), cost_approx boolean NOT NULL DEFAULT false, fees_by_count boolean NOT NULL DEFAULT false, surplus boolean NOT NULL DEFAULT false, brand_id uuid REFERENCES brands(id) ON DELETE SET NULL, brand_source text, listing_id uuid REFERENCES listings(id) ON DELETE SET NULL, received_at timestamptz, listed_at timestamptz, sold_at timestamptz, row_version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS stock_units_item_seq_uidx ON stock_units (order_item_id, seq)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS stock_units_state_idx ON stock_units (sale_state, place)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS stock_units_package_idx ON stock_units (package_id)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS stock_units_listing_idx ON stock_units (listing_id)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS stock_moves (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stock_unit_id uuid NOT NULL REFERENCES stock_units(id) ON DELETE CASCADE, from_state text, to_state text NOT NULL, reason text NOT NULL, note text, actor text NOT NULL, at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS stock_moves_unit_idx ON stock_moves (stock_unit_id, at)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS sales_import_batches (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), channel_id uuid NOT NULL REFERENCES sales_channels(id), file_name text, rows integer NOT NULL DEFAULT 0, created integer NOT NULL DEFAULT 0, updated integer NOT NULL DEFAULT 0, unmatched integer NOT NULL DEFAULT 0, actor text NOT NULL, committed_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS sales (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), channel_id uuid REFERENCES sales_channels(id), sold_at timestamptz NOT NULL, price numeric(18,2) NOT NULL, platform_fee numeric(18,2) NOT NULL DEFAULT 0, shipping_fee numeric(18,2) NOT NULL DEFAULT 0, shipped_at timestamptz, external_order_no text, status text NOT NULL DEFAULT 'expected', realized_at timestamptz, closed_at timestamptz, source text NOT NULL DEFAULT 'manual', import_batch_id uuid REFERENCES sales_import_batches(id) ON DELETE SET NULL, note text, created_by text, row_version integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS sales_channel_external_uidx ON sales (channel_id, external_order_no) WHERE external_order_no IS NOT NULL`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS sales_sold_at_idx ON sales (sold_at)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS sales_status_idx ON sales (status)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS sale_lines (sale_id uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE, stock_unit_id uuid NOT NULL REFERENCES stock_units(id), active boolean NOT NULL DEFAULT true, PRIMARY KEY (sale_id, stock_unit_id))`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS sale_lines_active_unit_uidx ON sale_lines (stock_unit_id) WHERE active`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS market_prices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL, title_key text NOT NULL, listing_id uuid REFERENCES listings(id) ON DELETE SET NULL, source text NOT NULL, price numeric(18,2) NOT NULL, currency text NOT NULL, url text, observed_at timestamptz NOT NULL DEFAULT now(), created_by text)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS market_prices_title_idx ON market_prices (title_key, observed_at)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS ai_summaries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, period text NOT NULL, content text NOT NULL, facts jsonb, model text, created_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS ai_summaries_kind_period_uidx ON ai_summaries (kind, period)`);
    },
  },
  {
    id: "0030_task_externals",
    description: "待办对接：飞书、Notion、Google Tasks 的待办对应表",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`CREATE TABLE IF NOT EXISTS task_externals (task_id uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, provider text NOT NULL, external_id text NOT NULL, container text, done boolean NOT NULL DEFAULT false, remote_due text, board_due_at timestamptz, gone boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS task_externals_provider_uidx ON task_externals (provider, external_id)`);
    },
  },
  {
    id: "0031_task_externals_mark",
    description: "待办对接：记同步序号，恢复旧备份后不把旧状态写到外面",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE task_externals ADD COLUMN IF NOT EXISTS mark integer NOT NULL DEFAULT 0`);
    },
  },
  {
    id: "0040_brands",
    description: "品牌识别：品牌的来源、「这不是品牌」，手动定过的商品品牌（v3.1）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual'`);
      await db.execute(sql`ALTER TABLE brands ADD COLUMN IF NOT EXISTS ignored boolean NOT NULL DEFAULT false`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS product_brands (name_key text PRIMARY KEY, name text NOT NULL, brand_id uuid REFERENCES brands(id) ON DELETE CASCADE, updated_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS stock_units_brand_idx ON stock_units (brand_id)`);
    },
  },
  {
    id: "0050_mail_list",
    description: "收到的邮件：哪次拉的、哪个邮箱，信上的标记、记住的发件人、哪几天读过（v3.15）",
    transactional: true,
    up: async (db) => {
      await db.execute(sql`ALTER TABLE source_records ADD COLUMN IF NOT EXISTS sync_run_id uuid`);
      await db.execute(sql`ALTER TABLE source_records ADD COLUMN IF NOT EXISTS mailbox_id text`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS source_records_run_idx ON source_records (sync_run_id)`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS source_records_at_idx ON source_records (received_at)`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS mail_marks (source_record_id uuid PRIMARY KEY REFERENCES source_records(id) ON DELETE CASCADE, mark text, note text NOT NULL DEFAULT '', task_id uuid, marked_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS mail_sender_rules (address text PRIMARY KEY, rule text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE TABLE IF NOT EXISTS mail_coverage (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mailbox_id text NOT NULL, kind text NOT NULL, from_at timestamptz NOT NULL, to_at timestamptz NOT NULL, read_at timestamptz NOT NULL DEFAULT now())`);
      await db.execute(sql`CREATE INDEX IF NOT EXISTS mail_coverage_box_idx ON mail_coverage (mailbox_id)`);
    },
  },
];

/**
 * 订单列表变动记录（v2.1.0，server/services/orders/listSnapshot.ts 用）。
 * 看板列表里每一单由 orders / order_items / order_packages / packages / events（包裹的）
 * 拼成（v2.37.0 起还有 order_tags，触发器在迁移 0018 里建），金额折算用 fx_rates。这些表一有改动，触发器就记下受影响的订单号；
 * fx_rates 变了记一行 order_id = NULL，表示整张表都要重算。
 * 触发器写在库里，所以任何写入路径（服务、脚本、导入）都逃不掉。
 */
async function applyOrderListChangeTriggers(db: AppDb): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_list_changes (
      seq bigserial PRIMARY KEY,
      order_id uuid
    )
  `);
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION order_list_note_order() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        INSERT INTO order_list_changes (order_id) VALUES (OLD.id);
      ELSE
        INSERT INTO order_list_changes (order_id) VALUES (NEW.id);
      END IF;
      RETURN NULL;
    END $$
  `);
  // order_items / order_packages: both carry order_id (an update may move a row).
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION order_list_note_child() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        INSERT INTO order_list_changes (order_id) VALUES (OLD.order_id);
      END IF;
      IF TG_OP <> 'DELETE' THEN
        INSERT INTO order_list_changes (order_id) VALUES (NEW.order_id);
      END IF;
      RETURN NULL;
    END $$
  `);
  // packages: every order the package is linked to. (Deleting a package
  // cascades to order_packages, whose own trigger notes the orders.)
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION order_list_note_package() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'DELETE' THEN
        INSERT INTO order_list_changes (order_id)
          SELECT order_id FROM order_packages WHERE package_id = NEW.id;
      END IF;
      RETURN NULL;
    END $$
  `);
  // events: only package events feed the list (packages[].lastEventAt).
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION order_list_note_event() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' AND OLD.object_type = 'package' THEN
        INSERT INTO order_list_changes (order_id)
          SELECT order_id FROM order_packages WHERE package_id = OLD.object_id;
      END IF;
      IF TG_OP <> 'DELETE' AND NEW.object_type = 'package' THEN
        INSERT INTO order_list_changes (order_id)
          SELECT order_id FROM order_packages WHERE package_id = NEW.object_id;
      END IF;
      RETURN NULL;
    END $$
  `);
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION order_list_note_all() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO order_list_changes (order_id) VALUES (NULL);
      RETURN NULL;
    END $$
  `);
  const triggers: [string, string, string][] = [
    ["orders", "order_list_note_order", "ROW"],
    ["order_items", "order_list_note_child", "ROW"],
    ["order_packages", "order_list_note_child", "ROW"],
    ["packages", "order_list_note_package", "ROW"],
    ["events", "order_list_note_event", "ROW"],
    ["fx_rates", "order_list_note_all", "STATEMENT"],
  ];
  for (const [table, fn, level] of triggers) {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${table}_order_list ON ${table}`));
    await db.execute(
      sql.raw(
        `CREATE TRIGGER ${table}_order_list AFTER INSERT OR UPDATE OR DELETE ON ${table} FOR EACH ${level} EXECUTE FUNCTION ${fn}()`,
      ),
    );
  }
}

export async function listAppliedMigrations(db: AppDb): Promise<string[]> {
  const res = await db.execute(
    sql`SELECT id FROM schema_migrations ORDER BY id`,
  );
  const rows = (res as unknown as { rows: { id: string }[] }).rows || [];
  return rows.map((r) => r.id);
}

export async function applyMigrations(db: AppDb): Promise<string[]> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      description text,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  const applied = new Set(await listAppliedMigrations(db));
  const ran: string[] = [];
  for (const m of MIGRATIONS) {
    if (applied.has(m.id)) continue;
    const record = async (d: AppDb) => {
      await d.execute(sql`
        INSERT INTO schema_migrations (id, description)
        VALUES (${m.id}, ${m.description})
        ON CONFLICT (id) DO NOTHING
      `);
    };
    if (m.transactional) {
      await db.transaction(async (tx) => {
        const t = tx as unknown as AppDb;
        await m.up(t);
        await record(t);
      });
    } else {
      await m.up(db);
      await record(db);
    }
    ran.push(m.id);
  }
  return ran;
}

/** Historical idempotent DDL (PGlite / Postgres). Frozen: do not add to it. */
async function applyBaselineSchema(db: AppDb): Promise<void> {
  try {
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  } catch {
    // PGlite may already expose gen_random_uuid() without pgcrypto.
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS orders (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      platform text NOT NULL,
      account_key text,
      order_no text,
      merge_key text,
      ordered_at timestamptz,
      currency text,
      amount numeric(18, 4),
      fx_rate numeric(18, 8),
      status text NOT NULL DEFAULT '待发货',
      anomaly_flags text[] DEFAULT '{}',
      latest_summary text,
      expected_delivery_date date,
      notes text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS orders_merge_key_uidx
    ON orders (merge_key) WHERE merge_key IS NOT NULL
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS orders_platform_idx ON orders (platform)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      name text NOT NULL,
      quantity integer NOT NULL DEFAULT 1,
      unit_price numeric(18, 4),
      sku text,
      raw jsonb
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS packages (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      carrier text,
      tracking_no text,
      carrier_tracking_key text,
      stage text NOT NULL DEFAULT 'pending_ship',
      anomaly_flags text[] DEFAULT '{}',
      latest_summary text,
      expected_delivery_date date,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS packages_tracking_idx ON packages (tracking_no)`);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS packages_carrier_tracking_key_idx
    ON packages (carrier_tracking_key)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_packages (
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      link_source text NOT NULL DEFAULT 'manual',
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (order_id, package_id)
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS consolidations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      forwarder text,
      consolidation_no text,
      warehouse text,
      fee numeric(18, 4),
      currency text,
      shipped_at timestamptz,
      status text DEFAULT 'open',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS consolidation_packages (
      consolidation_id uuid NOT NULL REFERENCES consolidations(id) ON DELETE CASCADE,
      package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      role text NOT NULL,
      PRIMARY KEY (consolidation_id, package_id, role)
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS source_records (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source text NOT NULL,
      external_id text NOT NULL,
      received_at timestamptz NOT NULL,
      subject text,
      storage_uri text,
      raw_text text,
      classification text,
      process_status text NOT NULL DEFAULT 'pending',
      process_result jsonb,
      dedupe_key text NOT NULL
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS source_records_dedupe_uidx
    ON source_records (dedupe_key)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      object_type text NOT NULL,
      object_id uuid NOT NULL,
      event_type text,
      occurred_at timestamptz NOT NULL,
      received_at timestamptz NOT NULL DEFAULT now(),
      summary text NOT NULL,
      raw_text text,
      source_record_id uuid,
      fingerprint text,
      is_user_confirmed boolean NOT NULL DEFAULT false
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS events_object_occurred_idx
    ON events (object_type, object_id, occurred_at DESC)
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS events_fingerprint_uidx
    ON events (object_type, object_id, fingerprint)
    WHERE fingerprint IS NOT NULL
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      type text NOT NULL,
      title text NOT NULL,
      object_type text,
      object_id uuid,
      due_at timestamptz,
      status text NOT NULL DEFAULT 'open',
      source text NOT NULL DEFAULT 'manual',
      source_record_id uuid,
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS tasks_status_due_idx ON tasks (status, due_at)`);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS review_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reason text NOT NULL,
      candidates jsonb,
      proposed jsonb,
      source_record_id uuid,
      status text NOT NULL DEFAULT 'open',
      resolution jsonb,
      resolved_by text,
      resolved_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      actor text NOT NULL,
      action text NOT NULL,
      object_type text,
      object_id uuid,
      summary text NOT NULL,
      diff jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS notion_mirrors (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      notion_page_id text,
      notion_url text,
      merge_key text,
      payload_hash text,
      status text NOT NULL DEFAULT 'pending',
      attempts integer NOT NULL DEFAULT 0,
      last_error text,
      last_synced_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS notion_mirrors_order_uidx
    ON notion_mirrors (order_id)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS notion_mirrors_status_idx
    ON notion_mirrors (status)
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS sync_runs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL,
      mode text NOT NULL,
      status text NOT NULL DEFAULT 'running',
      total integer NOT NULL DEFAULT 0,
      synced integer NOT NULL DEFAULT 0,
      failed integer NOT NULL DEFAULT 0,
      skipped integer NOT NULL DEFAULT 0,
      error text,
      started_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz
    )
  `);

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS notion_import_rows (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      notion_page_id text NOT NULL,
      merge_key text,
      flat jsonb NOT NULL,
      status text NOT NULL DEFAULT 'staged',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS notion_import_page_uidx
    ON notion_import_rows (notion_page_id)
  `);

  // G1 fulfillment coverage escape hatch (ARCHITECTURE_PLAN §5.3)
  await db.execute(sql`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS fulfillment_confirmed_at timestamptz
  `);
  await db.execute(sql`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS fulfillment_confirmed_by text
  `);

  // G1 field locks + optimistic versions (ARCHITECTURE_PLAN §5.4 / T11)
  await db.execute(sql`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS field_locks jsonb DEFAULT '{}'::jsonb
  `);
  await db.execute(sql`
    ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 1
  `);
  await db.execute(sql`
    ALTER TABLE review_items
    ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 1
  `);

  // G1 persistent sync job semantics (ARCHITECTURE_PLAN §7 / T02–T04)
  await db.execute(sql`
    ALTER TABLE notion_mirrors
    ADD COLUMN IF NOT EXISTS target_version integer NOT NULL DEFAULT 1
  `);
  await db.execute(sql`
    ALTER TABLE notion_mirrors
    ADD COLUMN IF NOT EXISTS synced_version integer
  `);
  await db.execute(sql`
    ALTER TABLE notion_mirrors
    ADD COLUMN IF NOT EXISTS lease_owner text
  `);
  await db.execute(sql`
    ALTER TABLE notion_mirrors
    ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz
  `);
  await db.execute(sql`
    ALTER TABLE notion_mirrors
    ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz
  `);

  // G2 import closed loop (ARCHITECTURE_PLAN §8.1 / §10.3–10.4 / T12)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS import_batches (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      source_kind text NOT NULL,
      input_digest text NOT NULL,
      ledger_digest text NOT NULL,
      status text NOT NULL DEFAULT 'previewed',
      idempotency_key text,
      summary jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      committed_at timestamptz
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS import_batches_idempotency_uidx
    ON import_batches (idempotency_key)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS import_batches_status_idx
    ON import_batches (status)
  `);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS import_batch_items (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      batch_id uuid NOT NULL REFERENCES import_batches(id) ON DELETE CASCADE,
      source_key text NOT NULL,
      planned_action text NOT NULL,
      status text NOT NULL DEFAULT 'planned',
      reason text,
      target_order_id uuid,
      payload jsonb,
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS import_batch_items_batch_source_uidx
    ON import_batch_items (batch_id, source_key)
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS import_batch_items_status_idx
    ON import_batch_items (status)
  `);

  // G2 remainder: commit lease for concurrent / lost-response (ARCHITECTURE_PLAN §7 / G2)
  await db.execute(sql`
    ALTER TABLE import_batches
    ADD COLUMN IF NOT EXISTS lease_owner text
  `);
  await db.execute(sql`
    ALTER TABLE import_batches
    ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz
  `);

  // G3 remainder: T18 deferred inbounds during write-freeze
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS deferred_inbounds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      kind text NOT NULL,
      payload jsonb NOT NULL,
      status text NOT NULL DEFAULT 'pending',
      error text,
      received_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS deferred_inbounds_status_idx
    ON deferred_inbounds (status, kind)
  `);

  // T17: cancelled order lines drop out of fulfillment coverage
  await db.execute(sql`
    ALTER TABLE order_items
    ADD COLUMN IF NOT EXISTS cancelled boolean NOT NULL DEFAULT false
  `);

  // §5.2 item ↔ package allocation (coverage without double-count)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_item_allocations (
      order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
      package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      quantity integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (order_item_id, package_id)
    )
  `);

  // §5.1 independent transport legs (packages.stage stays denormalized mirror)
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS package_legs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      package_id uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      seq integer NOT NULL DEFAULT 1,
      carrier text,
      tracking_no text,
      carrier_tracking_key text,
      stage text NOT NULL DEFAULT 'pending_ship',
      origin text,
      destination text,
      latest_summary text,
      closed_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS package_legs_package_idx
    ON package_legs (package_id)
  `);
  await db.execute(sql`
    CREATE UNIQUE INDEX IF NOT EXISTS package_legs_package_seq_uidx
    ON package_legs (package_id, seq)
  `);
  await db.execute(sql`
    INSERT INTO package_legs (
      package_id, seq, carrier, tracking_no, carrier_tracking_key,
      stage, latest_summary, created_at, updated_at
    )
    SELECT
      p.id, 1, p.carrier, p.tracking_no, p.carrier_tracking_key,
      p.stage, p.latest_summary, p.created_at, p.updated_at
    FROM packages p
    WHERE NOT EXISTS (
      SELECT 1 FROM package_legs l WHERE l.package_id = p.id
    )
  `);

  // §5.1: tag package timeline events onto the open transport leg when known
  await db.execute(sql`
    ALTER TABLE events
    ADD COLUMN IF NOT EXISTS package_leg_id uuid
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS events_package_leg_idx
    ON events (package_leg_id)
  `);
}

async function main() {
  // Offline migrate takes the maintenance lock (refuse if API holds runtime).
  // Pass --force only for emergency recovery after a crashed lock holder.
  const force = process.argv.includes("--force");
  if (force) {
    const { acquireDataDirLock } = await import("./dataDirLock.ts");
    acquireDataDirLock(getDataDir(), {
      mode: "maintenance",
      owner: "db:migrate",
      force: true,
    });
  }
  try {
    const db = await getDb({
      lockMode: "maintenance",
      lockOwner: "db:migrate",
    });
    const ran = await applyMigrations(db);
    console.log(
      ran.length
        ? `Migrations applied: ${ran.join(", ")} (PGlite dir: ${getDataDir()})`
        : `Schema up to date (PGlite dir: ${getDataDir()})`,
    );
  } finally {
    const { closeDb } = await import("./client.ts");
    await closeDb();
  }
}

const isDirect = process.argv[1]?.includes("migrate");
if (isDirect) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
